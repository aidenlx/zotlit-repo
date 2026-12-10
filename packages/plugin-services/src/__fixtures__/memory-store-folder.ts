import { Effect, Option } from "effect";

import type { StoreFile, StoreFolder } from "#worker/attachment-file/layout.ts";
import { storeFailed } from "#worker/attachment-file/file-store.ts";

interface Entry {
  bytes: Uint8Array;
  open: boolean;
}

/**
 * A store folder in memory that refuses what OPFS refuses: a second handle on
 * an open file, a removal of an open file, a call on a closed handle. Opening
 * yields first, as the OPFS calls behind it are asynchronous.
 */
export interface MemoryStoreFolder extends StoreFolder {
  /** Names in the order they were removed. */
  readonly removals: readonly string[];
  /** Cuts the last `bytes` bytes of an entry, as a write that a crash tore. */
  tear(name: string, bytes: number): void;
  /** Drops every entry, as the system does when it clears the store. */
  clear(): void;
}

const refused = (message: string) =>
  new DOMException(message, "NoModificationAllowedError");

function handleOf(entry: Entry): StoreFile {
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
      return buffer.byteLength;
    },
    truncate: (size) => {
      const target = live();
      const next = new Uint8Array(size);
      next.set(target.bytes.subarray(0, size));
      target.bytes = next;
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

export function memoryStoreFolder(): MemoryStoreFolder {
  const entries = new Map<string, Entry>();
  const removals: string[] = [];
  return {
    names: Effect.sync(() => [...entries.keys()]),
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
          return Option.some(handleOf(entry));
        },
        catch: storeFailed,
      }),
      ),
    remove: (name) =>
      Effect.try({
        try: () => {
          if (entries.get(name)?.open)
            throw refused("An open file cannot be removed");
          if (entries.delete(name)) removals.push(name);
        },
        catch: storeFailed,
      }),
    removals,
    tear: (name, bytes) => {
      const entry = entries.get(name);
      if (!entry) throw new Error(`No entry ${name}`);
      entry.bytes = entry.bytes.slice(0, entry.bytes.byteLength - bytes);
    },
    clear: () => entries.clear(),
  };
}
