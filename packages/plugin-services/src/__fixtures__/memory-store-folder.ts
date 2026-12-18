import { Effect, Option, Semaphore } from "effect";

import type { StoreFile, StoreFolder } from "#worker/attachment-file/layout.ts";
import { storeFailed } from "#worker/attachment-file/file-store.ts";

interface Entry {
  bytes: Uint8Array;
  open: boolean;
}

/**
 * A store folder in memory that refuses what OPFS refuses: a second handle on
 * an open file, a removal or a move of an open file, a call on a closed
 * handle. OPFS directory operations are asynchronous.
 */
export interface MemoryStoreFolder extends StoreFolder {
  readonly removals: readonly string[];
  /** A copy of the bytes of an entry, open or not; `undefined` when no entry has the name. */
  contents(name: string): Uint8Array | undefined;
  bytes(): number;
  /**
   * The most bytes that the entries held together since the folder was made
   * or since the last call, which starts the next count from what they hold.
   */
  peak(): number;
  /** Cuts the last `bytes` bytes of an entry, as a write that a crash tore. */
  tear(name: string, bytes: number): void;
  clear(): void;
  snapshotAfterCrash(): MemoryStoreFolder;
}

const refused = (message: string) =>
  new DOMException(message, "NoModificationAllowedError");

function handleOf(entry: Entry, changed: () => void): StoreFile {
  let closed = false;
  const live = () => {
    if (closed)
      throw new DOMException("The access handle is closed", "InvalidStateError");
    return entry;
  };
  return {
    getSize: () => live().bytes.byteLength,
    read: (buffer, { at }) => {
      const part = live().bytes.subarray(at, at + buffer.byteLength);
      buffer.set(part);
      return part.byteLength;
    },
    write: (buffer, { at }) => {
      const target = live();
      const end = at + buffer.byteLength;
      if (end > target.bytes.byteLength) {
        const grown = new Uint8Array(end);
        grown.set(target.bytes);
        target.bytes = grown;
      }
      target.bytes.set(buffer, at);
      changed();
      return buffer.byteLength;
    },
    truncate: (size) => {
      const target = live();
      const next = new Uint8Array(size);
      next.set(target.bytes.subarray(0, size));
      target.bytes = next;
      changed();
    },
    flush: () => {
      live();
    },
    close: () => {
      if (closed) return;
      closed = true;
      entry.open = false;
    },
  };
}

export function memoryStoreFolder(
  entries = new Map<string, Entry>(),
): MemoryStoreFolder {
  const mutex = Semaphore.makeUnsafe(1);
  const removals: string[] = [];
  const total = () => {
    let bytes = 0;
    for (const entry of entries.values()) bytes += entry.bytes.byteLength;
    return bytes;
  };
  let most = 0;
  const changed = () => {
    most = Math.max(most, total());
  };
  return {
    crossWorkerLock: Effect.map(mutex.take(1), () =>
      Effect.asVoid(mutex.release(1)),
    ),
    names: Effect.andThen(
      Effect.yieldNow,
      Effect.sync(() => [...entries.keys()]),
    ),
    open: (name, mode) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.try({
        try: () => {
          let entry = entries.get(name);
          if (!entry) {
            if (mode === "existing") return Option.none();
            entry = { bytes: new Uint8Array(0), open: false };
            entries.set(name, entry);
          }
          if (entry.open)
            throw refused(
              "Access Handles cannot be created if there is another open Access Handle",
            );
          entry.open = true;
          return Option.some(handleOf(entry, changed));
        },
        catch: storeFailed,
      }),
      ),
    remove: (name) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.try({
          try: () => {
            if (entries.get(name)?.open)
              throw refused("An open file cannot be removed");
            if (entries.delete(name)) removals.push(name);
          },
          catch: storeFailed,
        }),
      ),
    move: (from, to) =>
      Effect.andThen(
        Effect.yieldNow,
        Effect.try({
          try: () => {
            const entry = entries.get(from);
            if (!entry)
              throw new DOMException(`No entry ${from}`, "NotFoundError");
            if (entry.open) throw refused("An open file cannot be moved");
            if (entries.get(to)?.open) throw refused(`${to} is open`);
            entries.delete(from);
            entries.set(to, entry);
          },
          catch: storeFailed,
        }),
      ),
    entries: Effect.andThen(
      Effect.yieldNow,
      Effect.sync(() =>
        Array.from(entries, ([name, listed]) => ({
          name,
          file: Effect.andThen(
            Effect.yieldNow,
            Effect.try({
              try: () => {
                const entry = entries.get(name);
                if (entry !== listed)
                  throw new DOMException(`No entry ${name}`, "NotFoundError");
                return {
                  size: entry.bytes.byteLength,
                  arrayBuffer: () => Promise.resolve(entry.bytes.slice().buffer),
                };
              },
              catch: storeFailed,
            }),
          ),
        })),
      ),
    ),
    removals,
    contents: (name) => entries.get(name)?.bytes.slice(),
    bytes: total,
    peak: () => {
      const answer = Math.max(most, total());
      most = total();
      return answer;
    },
    tear: (name, bytes) => {
      const entry = entries.get(name);
      if (!entry) throw new Error(`No entry ${name}`);
      entry.bytes = entry.bytes.slice(0, entry.bytes.byteLength - bytes);
    },
    clear: () => entries.clear(),
    snapshotAfterCrash: () =>
      memoryStoreFolder(
        new Map(
          Array.from(entries, ([name, entry]) => [
            name,
            { bytes: entry.bytes.slice(), open: false },
          ]),
        ),
      ),
  };
}
