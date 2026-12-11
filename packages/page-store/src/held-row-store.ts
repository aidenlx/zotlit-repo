import type { FileFacts, RowStore, StoredChunk } from "./row-store.ts";

interface HeldFile {
  deleted: boolean;
  deletedFrom?: number;
  facts?: FileFacts;
  readonly chunks: Map<number, Uint8Array>;
}

type Layer = Map<string, HeldFile>;

export interface HeldRowStore extends RowStore {
  /** Writes each held commit to the store below in one transaction of it. */
  flush(): void;
  readonly heldBytes: () => number;
}

/**
 * A row store that holds the transactions of the page store (one for each
 * SQLite commit) in memory, and writes them to `below` in one transaction
 * when the held chunk bytes pass `limitBytes`, or at `flush`. Each write
 * holds the files as they were at a SQLite commit, so a stop loses only the
 * held commits. A chunk that several held commits change is one row, not one
 * row for each commit.
 */
export function heldRowStore(
  below: RowStore,
  { limitBytes }: { readonly limitBytes: number },
): HeldRowStore {
  let held: Layer = new Map();
  let open: Layer | undefined;
  const fileBytes = new Map<string, number>();
  let heldBytes = 0;

  const layers = (file: string) =>
    [held.get(file), open?.get(file)].filter((layer) => layer !== undefined);
  const top = (file: string) => {
    let found = open?.get(file);
    if (!found)
      open?.set(file, (found = { deleted: false, chunks: new Map() }));
    return found!;
  };
  const count = (file: string) => {
    const before = fileBytes.get(file) ?? 0;
    let bytes = 0;
    for (const data of held.get(file)?.chunks.values() ?? [])
      bytes += data.byteLength;
    fileBytes.set(file, bytes);
    heldBytes += bytes - before;
  };
  const merge = (file: string, next: HeldFile) => {
    const kept = held.get(file);
    if (!kept || next.deleted) {
      held.set(file, next);
      return;
    }
    if (next.deletedFrom !== undefined) {
      kept.deletedFrom = Math.min(
        kept.deletedFrom ?? next.deletedFrom,
        next.deletedFrom,
      );
      for (const index of kept.chunks.keys())
        if (index >= next.deletedFrom) kept.chunks.delete(index);
    }
    for (const [index, data] of next.chunks) kept.chunks.set(index, data);
    if (next.facts) kept.facts = next.facts;
  };

  const flush = () => {
    if (held.size === 0) return;
    below.transaction(() => {
      for (const [file, { deleted, deletedFrom, facts, chunks }] of held) {
        if (deleted) below.deleteFile(file);
        else if (deletedFrom !== undefined)
          below.deleteChunks(file, deletedFrom);
        for (const [index, data] of chunks)
          below.writeChunk(file, { index, data });
        if (facts) below.writeFile(file, facts);
      }
    });
    held = new Map();
    fileBytes.clear();
    heldBytes = 0;
  };

  const write = (change: () => void) =>
    open ? change() : store.transaction(change);

  const store: HeldRowStore = {
    rows: below.rows,
    flush,
    heldBytes: () => heldBytes,
    readSettings: () => below.readSettings(),
    writeSettings: (settings) => below.writeSettings(settings),
    readFile(file) {
      for (const layer of layers(file).toReversed()) {
        if (layer.facts) return layer.facts;
        if (layer.deleted) return undefined;
      }
      return below.readFile(file);
    },
    writeFile(file, facts) {
      write(() => {
        top(file).facts = facts;
      });
    },
    deleteFile(file) {
      write(() => {
        open?.set(file, { deleted: true, chunks: new Map() });
      });
    },
    readChunks(file, from, to) {
      const over = layers(file);
      const found = new Map<number, Uint8Array>();
      if (!over.some((layer) => layer.deleted)) {
        const end = Math.min(
          to,
          ...over.map((layer) => layer.deletedFrom ?? to),
        );
        for (const { index, data } of below.readChunks(file, from, end))
          found.set(index, data);
      }
      for (const layer of over) {
        if (layer.deleted) found.clear();
        if (layer.deletedFrom !== undefined)
          for (const index of found.keys())
            if (index >= layer.deletedFrom) found.delete(index);
        for (const [index, data] of layer.chunks)
          if (index >= from && index < to) found.set(index, data);
      }
      return [...found]
        .toSorted(([a], [b]) => a - b)
        .map(([index, data]): StoredChunk => ({ index, data }));
    },
    writeChunk(file, { index, data }) {
      write(() => {
        top(file).chunks.set(index, data);
      });
    },
    deleteChunks(file, from) {
      write(() => {
        const layer = top(file);
        layer.deletedFrom = Math.min(layer.deletedFrom ?? from, from);
        for (const index of layer.chunks.keys())
          if (index >= from) layer.chunks.delete(index);
      });
    },
    transaction(body) {
      if (open) return body();
      const writes: Layer = new Map();
      open = writes;
      try {
        const result = body();
        open = undefined;
        for (const [file, next] of writes) {
          merge(file, next);
          count(file);
        }
        if (heldBytes > limitBytes) flush();
        return result;
      } finally {
        open = undefined;
      }
    },
  };
  return store;
}
