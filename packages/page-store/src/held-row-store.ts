import type { FileFacts, RowStore, StoredChunk } from "./row-store.ts";

interface HeldFile {
  readonly deleted: boolean;
  deletedFrom?: number;
  facts?: FileFacts;
  readonly chunks: Map<number, Uint8Array>;
}

type Layer = Map<string, HeldFile>;

interface Held {
  readonly files: Layer;
  readonly bytes: number;
}

const NOTHING_HELD: Held = { files: new Map(), bytes: 0 };

export interface HeldRowStore extends RowStore {
  /** Writes each held commit to the store below in one transaction of it. */
  flush(): void;
  readonly heldBytes: () => number;
}

const bytesOf = (file: HeldFile | undefined) => {
  let bytes = 0;
  for (const data of file?.chunks.values() ?? []) bytes += data.byteLength;
  return bytes;
};

const merged = (kept: HeldFile | undefined, next: HeldFile): HeldFile => {
  if (!kept || next.deleted) return next;
  const chunks = new Map(kept.chunks);
  if (next.deletedFrom !== undefined)
    for (const index of chunks.keys())
      if (index >= next.deletedFrom) chunks.delete(index);
  for (const [index, data] of next.chunks) chunks.set(index, data);
  return {
    deleted: kept.deleted,
    deletedFrom:
      next.deletedFrom === undefined
        ? kept.deletedFrom
        : Math.min(kept.deletedFrom ?? next.deletedFrom, next.deletedFrom),
    facts: next.facts ?? kept.facts,
    chunks,
  };
};

const withCommit = ({ files, bytes }: Held, writes: Layer): Held => {
  const next = new Map(files);
  let total = bytes;
  for (const [file, write] of writes) {
    const kept = files.get(file);
    const after = merged(kept, write);
    total += bytesOf(after) - bytesOf(kept);
    next.set(file, after);
  }
  return { files: next, bytes: total };
};

/**
 * A row store that holds the transactions of the page store in memory. Each
 * transaction is one SQLite commit. The store writes the held commits to
 * `below` when their chunk bytes pass `limitBytes`, and at `flush`.
 * Each transaction runs in a transaction of `below`. When the chunks of one
 * transaction pass the limit, the store writes them and the held commits to
 * `below` in that transaction. Then the remaining writes of the transaction go
 * directly to `below`. Thus the store holds a maximum of two times the limit
 * and one chunk. A failed transaction keeps the held commits as they were.
 * Each write to `below` holds the files as they were at a SQLite commit. Thus
 * a stop loses only the held commits.
 * A chunk that several held commits change is one row.
 * Staged segments go directly to `below`. A move names one of them, so it and
 * the rest of its transaction go to `below` too, after the held commits.
 */
export function heldRowStore(
  below: RowStore,
  { limitBytes }: { readonly limitBytes: number },
): HeldRowStore {
  let held = NOTHING_HELD;
  let open: Layer | undefined;
  let openBytes = 0;
  let writingThrough = false;

  const layers = (file: string) =>
    [held.files.get(file), open?.get(file)].filter(
      (layer) => layer !== undefined,
    );
  const top = (file: string) => {
    let found = open?.get(file);
    if (!found)
      open?.set(file, (found = { deleted: false, chunks: new Map() }));
    return found!;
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
  const flush = () => {
    if (held.files.size === 0) return;
    below.transaction(() => writeBelow(held.files));
    held = NOTHING_HELD;
  };
  const startWriteThrough = () => {
    writeBelow(held.files);
    writeBelow(open!);
    held = NOTHING_HELD;
    open!.clear();
    writingThrough = true;
  };

  const write = (change: () => void, direct: () => void) => {
    if (!open) store.transaction(change);
    else if (writingThrough) direct();
    else change();
  };

  const writeThrough = (change: () => void) => {
    if (!open) {
      store.transaction(() => writeThrough(change));
      return;
    }
    if (!writingThrough) startWriteThrough();
    change();
  };

  const store: HeldRowStore = {
    rows: below.rows,
    flush,
    heldBytes: () => held.bytes,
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
    readMoves: () => below.readMoves(),
    writeMove: (file, move) => writeThrough(() => below.writeMove(file, move)),
    deleteSegment: (file, segment) =>
      writeThrough(() => below.deleteSegment(file, segment)),
    wipes: (file) => below.wipes(file),
    transaction(body) {
      if (open) return body();
      const before = held;
      let after = NOTHING_HELD;
      try {
        const result = below.transaction(() => {
          const writes: Layer = new Map();
          open = writes;
          openBytes = 0;
          try {
            const value = body();
            if (!writingThrough) {
              const next = withCommit(held, writes);
              if (next.bytes > limitBytes) writeBelow(next.files);
              else after = next;
            }
            return value;
          } finally {
            open = undefined;
          }
        });
        held = after;
        return result;
      } catch (error) {
        held = before;
        throw error;
      } finally {
        writingThrough = false;
      }
    },
  };
  return store;
}
