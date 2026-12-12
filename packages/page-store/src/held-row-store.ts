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
 * A row store that holds the transactions of the page store in memory. Each
 * transaction is one SQLite commit. The store writes the held commits to
 * `below` when their chunk bytes pass `limitBytes`, and at `flush`.
 * Each transaction runs in a transaction of `below`. When the chunks of one
 * transaction pass the limit, the store writes them and the held commits to
 * `below` in that transaction. Then the remaining writes of the transaction go
 * directly to `below`. Thus the store holds a maximum of two times the limit
 * and one chunk. A failed transaction keeps the held commits.
 * Each write to `below` holds the files as they were at a SQLite commit. Thus
 * a stop loses only the held commits.
 * A chunk that several held commits change is one row.
 * Staged segments go directly to `below`.
 */
export function heldRowStore(
  below: RowStore,
  { limitBytes }: { readonly limitBytes: number },
): HeldRowStore {
  let held: Layer = new Map();
  let open: Layer | undefined;
  let openBytes = 0;
  let writingThrough = false;
  let parked:
    | {
        readonly held: Layer;
        readonly fileBytes: Map<string, number>;
        readonly heldBytes: number;
      }
    | undefined;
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

  const writeBelow = (layer: Layer) => {
    for (const [file, { deleted, deletedFrom, facts, chunks }] of layer) {
      if (deleted) below.deleteFile(file);
      else if (deletedFrom !== undefined) below.deleteChunks(file, deletedFrom);
      for (const [index, data] of chunks)
        below.writeChunk(file, { index, data });
      if (facts) below.writeFile(file, facts);
    }
  };
  const forgetHeld = () => {
    held = new Map();
    fileBytes.clear();
    heldBytes = 0;
  };
  const flush = () => {
    if (held.size === 0) return;
    below.transaction(() => writeBelow(held));
    forgetHeld();
  };
  const startWriteThrough = () => {
    writeBelow(held);
    writeBelow(open!);
    parked = { held, fileBytes: new Map(fileBytes), heldBytes };
    forgetHeld();
    open!.clear();
    writingThrough = true;
  };

  const write = (change: () => void, direct: () => void) => {
    if (!open) store.transaction(change);
    else if (writingThrough) direct();
    else change();
  };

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
      write(
        () => {
          top(file).facts = facts;
        },
        () => below.writeFile(file, facts),
      );
    },
    deleteFile(file) {
      write(
        () => {
          open?.set(file, { deleted: true, chunks: new Map() });
        },
        () => below.deleteFile(file),
      );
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
    writeChunk(file, chunk) {
      write(
        () => {
          top(file).chunks.set(chunk.index, chunk.data);
          openBytes += chunk.data.byteLength;
          if (openBytes > limitBytes) startWriteThrough();
        },
        () => below.writeChunk(file, chunk),
      );
    },
    deleteChunks(file, from) {
      write(
        () => {
          const layer = top(file);
          layer.deletedFrom = Math.min(layer.deletedFrom ?? from, from);
          for (const index of layer.chunks.keys())
            if (index >= from) layer.chunks.delete(index);
        },
        () => below.deleteChunks(file, from),
      );
    },
    readStaged: (file, segment, range) =>
      below.readStaged(file, segment, range),
    writeStaged: (file, staged) => below.writeStaged(file, staged),
    deleteStaged: (file) => below.deleteStaged(file),
    transaction(body) {
      if (open) return body();
      let sent = false;
      try {
        const result = below.transaction(() => {
          const writes: Layer = new Map();
          open = writes;
          openBytes = 0;
          try {
            const value = body();
            if (!writingThrough) {
              for (const [file, next] of writes) {
                merge(file, next);
                count(file);
              }
              if (heldBytes > limitBytes) {
                writeBelow(held);
                sent = true;
              }
            }
            return value;
          } finally {
            open = undefined;
            writingThrough = false;
          }
        });
        if (sent) forgetHeld();
        return result;
      } catch (error) {
        if (parked) {
          ({ held } = parked);
          fileBytes.clear();
          for (const [file, bytes] of parked.fileBytes)
            fileBytes.set(file, bytes);
          ({ heldBytes } = parked);
        }
        throw error;
      } finally {
        parked = undefined;
      }
    },
  };
  return store;
}
