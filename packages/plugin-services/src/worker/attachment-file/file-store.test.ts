import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import { Rpc } from "effect/rpc";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";

import { makeFileStore, storeFailed } from "./file-store.ts";
import type { StoreFile, StoreFolder } from "./layout.ts";
import {
  decodeInventory,
  encodeHead,
  entryName,
  parseEntryName,
} from "./layout.ts";
import { AttachmentStoreRpc } from "./rpc.ts";
import type { FileIdentity } from "./source.ts";
import type { AttachmentStore, EvictionGuard, StoreFailed } from "./store.ts";

import { fileIdentity } from "#__fixtures__/attachment-file.ts";
import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";

type Store = AttachmentStore["Service"];

const SIZE = 64;
const files = new Map<string, Uint8Array>();
const sample = (seed: number, size = SIZE): FileIdentity => {
  const bytes = Uint8Array.from(
    { length: size },
    (_, i) => (seed + i * 7) & 255,
  );
  new DataView(bytes.buffer).setUint32(0, seed);
  const file = fileIdentity(bytes);
  files.set(file.md5, bytes);
  return file;
};
const dataName = (file: FileIdentity) =>
  entryName({ kind: "data", md5: file.md5 });
const fileA = sample(1001);
const fileB = sample(1002);
const fileC = sample(1003);
const fileD = sample(1004);
const ownerA = {
  attachmentKey: "AAAA2345",
  itemKey: "IAAA2345",
  name: "Lovelace 1843.pdf",
};
const ownerB = {
  attachmentKey: "BBBB2345",
  itemKey: "IBBB2345",
  name: "B.pdf",
};
const ownerC = {
  attachmentKey: "CCCC2345",
  itemKey: "ICCC2345",
  name: "C.pdf",
};

const bytesOf = (file: FileIdentity) => files.get(file.md5)!.slice();
const range = (file: FileIdentity, start: number, end: number) =>
  bytesOf(file).slice(start, end);

const inStore = <A, E>(
  folder: StoreFolder,
  run: (store: Store) => Effect.Effect<A, E>,
) =>
  Effect.scoped(Effect.flatMap(makeFileStore(folder), (store) => run(store)));

const writeWhole = (store: Store, file: FileIdentity) =>
  store.write(file, 0, bytesOf(file));
const NO_TABS: EvictionGuard = { open: [] };

const keyOf = (i: number, letter: string) =>
  `${letter}${String(i).padStart(3, "0").replaceAll("0", "Z").replaceAll("1", "Y")}2345`;
const fileOf = (i: number): FileIdentity => sample(i, 16);
const ownerOf = (i: number) => ({
  attachmentKey: keyOf(i, "A"),
  itemKey: keyOf(i, "I"),
  name: `${i}.pdf`,
});
const FILES = 300;
const stored = Array.from({ length: FILES }, (_, i) => i);

const storeEach = (store: Store, files: readonly number[]) =>
  Effect.forEach(
    files,
    (i) =>
      Effect.gen(function* () {
        yield* store.open(fileOf(i), ownerOf(i));
        yield* writeWhole(store, fileOf(i));
        yield* store.close(fileOf(i));
      }),
    { concurrency: 1, discard: true },
  );

const countingReads = (folder: MemoryStoreFolder) => {
  const reads: string[] = [];
  const counted = (name: string, file: StoreFile): StoreFile => ({
    ...file,
    getSize: () => {
      if (name !== "owners") reads.push(name);
      return file.getSize();
    },
    read: (buffer, options) => {
      if (name !== "owners") reads.push(name);
      return file.read(buffer, options);
    },
  });
  const wrapped: StoreFolder = {
    names: folder.names,
    entries: folder.entries,
    remove: (name) => folder.remove(name),
    move: (from, to) => folder.move(from, to),
    open: (name, mode) =>
      Effect.map(folder.open(name, mode), (file) =>
        Option.map(file, (handle) => counted(name, handle)),
      ),
  };
  return { folder: wrapped, reads };
};

const failure = <A>(effect: Effect.Effect<A, StoreFailed>) =>
  Effect.map(Effect.flip(effect), (error) => error._tag);

const WEBKIT_HANDLES = 253;

const cappedHandles = (base: StoreFolder, cap: number) => {
  let open = 0;
  let peak = 0;
  const counted = (file: StoreFile): StoreFile => {
    let closed = false;
    return {
      getSize: () => file.getSize(),
      read: (buffer, options) => file.read(buffer, options),
      write: (buffer, options) => file.write(buffer, options),
      truncate: (size) => file.truncate(size),
      flush: () => file.flush(),
      close: () => {
        if (!closed) open -= 1;
        closed = true;
        file.close();
      },
    };
  };
  const folder: StoreFolder = {
    names: base.names,
    entries: base.entries,
    remove: (name) => base.remove(name),
    move: (from, to) => base.move(from, to),
    open: (name, mode) =>
      open >= cap
        ? Effect.fail(
            storeFailed(
              new DOMException("Invalid platform file handle", "UnknownError"),
            ),
          )
        : Effect.map(base.open(name, mode), (file) => {
            if (Option.isNone(file)) return file;
            open += 1;
            peak = Math.max(peak, open);
            return Option.some(counted(file.value));
          }),
  };
  return { folder, open: () => open, peak: () => peak };
};

type Fault =
  | {
      readonly call: "remove" | "create" | "truncate";
      readonly entry: string;
    }
  | { readonly call: "write"; readonly entry: string; readonly lands: number };

const endingAt = (base: StoreFolder, fault: Fault | null) => {
  let armed = false;
  const ends = (call: string, entry: string) => {
    if (!armed || fault?.call !== call || fault.entry !== entry) return false;
    armed = false;
    return true;
  };
  const ended = (call: string, entry: string) =>
    new Error(`The Worker ended at ${call} ${entry}`);
  const handle = (entry: string, file: StoreFile): StoreFile => ({
    ...file,
    write: (buffer, options) => {
      if (fault?.call !== "write" || !ends("write", entry))
        return file.write(buffer, options);
      file.write(buffer.subarray(0, fault.lands), options);
      throw ended("write", entry);
    },
    truncate: (size) => {
      if (ends("truncate", entry)) throw ended("truncate", entry);
      file.truncate(size);
    },
  });
  const folder: StoreFolder = {
    names: base.names,
    entries: base.entries,
    open: (entry, mode) =>
      Effect.suspend(() =>
        ends(mode, entry)
          ? Effect.fail(storeFailed(ended(mode, entry)))
          : Effect.map(
              base.open(entry, mode),
              Option.map((file) => handle(entry, file)),
            ),
      ),
    remove: (entry) =>
      Effect.suspend(() =>
        ends("remove", entry)
          ? Effect.fail(storeFailed(ended("remove", entry)))
          : base.remove(entry),
      ),
    move: (from, to) => base.move(from, to),
  };
  return {
    folder,
    arm: () => {
      armed = true;
    },
  };
};

const SWAP_POINTS: readonly (readonly [string, Fault | null])[] = [
  [
    "before the removal of the older file",
    { call: "remove", entry: dataName(fileA) },
  ],
  [
    "between the removals of the older file",
    { call: "remove", entry: `${fileA.md5}.head` },
  ],
  ["before the inventory write", { call: "create", entry: "buffer" }],
  [
    "inside the inventory checksum",
    { call: "write", entry: "buffer", lands: 16 },
  ],
  [
    "inside the inventory records",
    { call: "write", entry: "buffer", lands: 64 },
  ],
  [
    "between the inventory write and its truncate",
    { call: "truncate", entry: "buffer" },
  ],
  ["after the record", null],
];

const dataWithNoOwner = (folder: MemoryStoreFolder) =>
  Effect.map(folder.names, (names) => {
    const records = decodeInventory(folder.contents("owners")!);
    const owners =
      records && "owners" in records ? records.owners.values() : [];
    const named = new Set<string | null>(
      Array.from(owners).flatMap((record) => [record.md5, record.newerInPart]),
    );
    return names.filter((name) => {
      const entry = parseEntryName(name);
      return entry?.kind === "data" && !named.has(entry.md5);
    });
  });

describe("kept copies and exact transfers", () => {
  it.effect.each([
    [1, false],
    [1, true],
    [2, false],
  ] as const)(
    "drops legacy inventory %i (checked ranges %s) but preserves Keep selections",
    ([version, checkedRanges]) =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.setKept(ownerA.itemKey, true);
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
          }),
        );
        const inventory = folder.contents("owners")!;
        const records = inventory.subarray(32);
        expect(records[0]).toBe(1);
        records[0] = version;
        const body = JSON.stringify({
          ...(checkedRanges && { checkedRanges }),
          owners: [
            [
              ownerA.attachmentKey,
              {
                md5: fileA.md5,
                itemKey: ownerA.itemKey,
                name: ownerA.name,
                newerInPart: null,
              },
            ],
          ],
          kept: [ownerA.itemKey],
          removing: "-".repeat(32),
        });
        records.fill(0x20, 5);
        records.set(new TextEncoder().encode(body), 5);
        inventory.set(createHash("sha256").update(records).digest());
        const opened = yield* folder.open("owners", "existing");
        const handle = Option.getOrThrow(opened);
        handle.write(inventory, { at: 0 });
        handle.close();
        for (let attempt = 0; attempt < 2; attempt++) {
          yield* inStore(folder, (store) =>
            Effect.gen(function* () {
              const present = yield* store.open(fileA, ownerA);
              const prefix = yield* store.read(fileA, 0, 4);
              const kept = yield* store.keptItems;
              expect({ present, prefix, kept }).toEqual({
                present: [],
                prefix: Option.none(),
                kept: [ownerA.itemKey],
              });
            }),
          );
        }
        expect(folder.contents(dataName(fileA))).toBeUndefined();
      }),
  );

  it.effect.each(["missing", "torn"])(
    "clears the cache when the inventory is %s and resumes eviction",
    (damage) =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.andThen(store.open(fileA, ownerA), writeWhole(store, fileA)),
        );
        if (damage === "torn") folder.tear("owners", 1);
        else yield* folder.remove("owners");
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            const read = yield* store.read(fileA, 0, SIZE);
            expect(read).toEqual(Option.none());
            const found = yield* store.find(ownerA.attachmentKey);
            expect(found).toEqual(Option.none());
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
          }),
        );
        const fit = yield* inStore(folder, (store) =>
          store.evict({ kind: "fit", limit: 0 }, NO_TABS),
        );
        expect(fit.freed).toBe(SIZE);
      }),
  );

  it.effect.each([1, 2, 3, 7, 16])(
    "transfers each range and staged part with at most %i bytes per call",
    (cap) =>
      Effect.gen(function* () {
        const base = memoryStoreFolder();
        const folder: StoreFolder = {
          ...base,
          open: (name, mode) =>
            Effect.map(
              base.open(name, mode),
              Option.map((file) => ({
                ...file,
                read: (buffer, options) =>
                  file.read(buffer.subarray(0, cap), options),
                write: (buffer, options) =>
                  file.write(buffer.subarray(0, cap), options),
              })),
            ),
        };
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerB);
            const part = yield* store.begin(fileB, ownerB);
            yield* store.stage(part, 0, bytesOf(fileB));
            yield* store.commit(part);
          }),
        );
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (const [file, owner] of [
              [fileA, ownerA],
              [fileB, ownerB],
            ] as const) {
              const found = yield* store.find(owner.attachmentKey);
              expect(found).toEqual(Option.some({ file, owner }));
              const read = yield* store.read(file, 0, SIZE);
              expect(read).toEqual(Option.some(bytesOf(file)));
            }
          }),
        );
      }),
  );

  it.effect.each(["read", "write", "stage"])(
    "refuses a %s that stops making progress",
    (operation) =>
      Effect.gen(function* () {
        const base = memoryStoreFolder();
        const folder: StoreFolder = {
          ...base,
          open: (name, mode) =>
            Effect.map(
              base.open(name, mode),
              Option.map((file) => ({
                ...file,
                read: (buffer, options) =>
                  name === dataName(fileA) ? 0 : file.read(buffer, options),
                write: (buffer, options) =>
                  operation !== "read" && name.endsWith(".part")
                    ? 0
                    : file.write(buffer, options),
              })),
            ),
        };
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            if (operation === "stage") {
              const part = yield* store.begin(fileA, ownerA);
              const staged = yield* failure(
                store.stage(part, 0, bytesOf(fileA)),
              );
              expect(staged).toBe("StoreFailed");
              const committed = yield* failure(store.commit(part));
              expect(committed).toBe("StoreFailed");
            } else if (operation === "read") {
              yield* writeWhole(store, fileA);
              const read = yield* failure(store.read(fileA, 0, SIZE));
              expect(read).toBe("StoreFailed");
            } else {
              const written = yield* failure(writeWhole(store, fileA));
              expect(written).toBe("StoreFailed");
              expect(base.contents(dataName(fileA))).toBeUndefined();
            }
          }),
        );
      }),
  );
});

describe("the file store", () => {
  it.effect("reads ranges written out of order back as the file", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          yield* store.open(fileA, ownerA);
          const part = yield* store.begin(fileA, ownerA);
          for (const start of [32, 0, 48, 16])
            yield* store.stage(part, start, range(fileA, start, start + 16));
          yield* store.commit(part);
        }),
      );
      const [presence, whole] = yield* inStore(folder, (store) =>
        Effect.all([store.open(fileA, ownerA), store.read(fileA, 0, SIZE)], {
          concurrency: 1,
        }),
      );
      expect(presence).toEqual([{ start: 0, end: SIZE }]);
      expect(whole).toEqual(Option.some(bytesOf(fileA)));
    }),
  );

  it.effect("keeps staged ranges private even after an incomplete commit", () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      const part = yield* store.begin(fileA, ownerA);
      yield* store.stage(part, 0, range(fileA, 0, 16));
      yield* store.stage(part, 32, range(fileA, 32, 48));
      yield* Effect.flip(store.commit(part));
      const read = yield* store.read(fileA, 0, 16);
      expect(read).toEqual(Option.none());
    }),
  );

  it.effect("keeps just one copy after the same write twice", () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      yield* writeWhole(store, fileA);
      yield* writeWhole(store, fileA);
      const usage = yield* store.usage;
      expect(usage).toEqual({ kept: 0, notKept: SIZE });
    }),
  );

  it.effect("refuses a range outside the file", () =>
    Effect.gen(function* () {
      const [failures, presence] = yield* inStore(
        memoryStoreFolder(),
        (store) =>
          Effect.all(
            [
              Effect.all(
                [
                  failure(store.write(fileA, SIZE - 8, new Uint8Array(16))),
                  failure(store.write(fileA, -1, new Uint8Array(1))),
                  failure(store.read(fileA, SIZE - 8, 16)),
                  failure(store.read(fileA, -1, 1)),
                ],
                { concurrency: 1 },
              ),
              store.open(fileA, ownerA),
            ],
            { concurrency: 1 },
          ),
      );
      expect(failures).toEqual(Array(4).fill("StoreFailed"));
      expect(presence).toEqual([]);
    }),
  );

  it.effect("refuses even the prefix of a truncated file", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) => writeWhole(store, fileA));
      folder.tear(dataName(fileA), 8);
      const [presence, tail] = yield* inStore(folder, (store) =>
        Effect.all([store.open(fileA, ownerA), store.read(fileA, 48, 16)], {
          concurrency: 1,
        }),
      );
      expect(presence).toEqual([]);
      expect(tail).toEqual(Option.none());
    }),
  );

  it.effect("reads a cleared folder as empty and writes into it again", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.andThen(store.open(fileA, ownerA), writeWhole(store, fileA)),
      );
      folder.clear();
      const [found, read, presence, written] = yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          const before = yield* Effect.all(
            [
              store.find(ownerA.attachmentKey),
              store.read(fileA, 0, 16),
              store.open(fileA, ownerA),
            ],
            { concurrency: 1 },
          );
          yield* writeWhole(store, fileA);
          return [...before, yield* store.read(fileA, 16, 16)] as const;
        }),
      );
      expect(found).toEqual(Option.none());
      expect(read).toEqual(Option.none());
      expect(presence).toEqual([]);
      expect(written).toEqual(Option.some(range(fileA, 16, 32)));
    }),
  );

  it.effect(
    "finds the file, the item and the name an attachment was last opened with",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const renamed = { ...ownerA, name: "論文.pdf" };
        const found = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            const before = yield* store.find(ownerA.attachmentKey);
            yield* store.open(fileA, ownerA);
            const opened = yield* store.find(ownerA.attachmentKey);
            yield* store.open(fileB, renamed);
            return [before, opened, yield* store.find(ownerA.attachmentKey)];
          }),
        );
        expect(found).toEqual([
          Option.none(),
          Option.some({ file: fileA, owner: ownerA }),
          Option.some({ file: fileB, owner: renamed }),
        ]);
        const restarted = yield* inStore(folder, (store) =>
          store.find(ownerA.attachmentKey),
        );
        expect(restarted).toEqual(Option.some({ file: fileB, owner: renamed }));
      }),
  );

  it.effect(
    "drops every owner of an unpublished file and keeps the others",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const [found, readA, readB] = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* store.open(fileA, { ...ownerC, name: "copy.pdf" });
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.drop(fileA);
            yield* store.drop(fileA);
            return yield* Effect.all(
              [
                Effect.forEach(
                  [ownerA, ownerB, ownerC],
                  ({ attachmentKey }) =>
                    Effect.map(store.find(attachmentKey), (found) =>
                      Option.isSome(found),
                    ),
                  { concurrency: 1 },
                ),
                store.read(fileA, 0, SIZE),
                store.read(fileB, 0, SIZE),
              ],
              { concurrency: 1 },
            );
          }),
        );
        expect(found).toEqual([false, true, false]);
        expect(readA).toEqual(Option.none());
        expect(readB).toEqual(Option.some(bytesOf(fileB)));
      }),
  );

  it.effect("finds no file whose head is torn", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) => store.open(fileA, ownerA));
      folder.tear(`${fileA.md5}.head`, 1);
      const found = yield* inStore(folder, (store) =>
        store.find(ownerA.attachmentKey),
      );
      expect(found).toEqual(Option.none());
    }),
  );

  it.effect(
    "evicts files that are not kept, least recently opened first, until they fit",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const [afterFirst, afterSecond] = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (const [file, owner] of [
              [fileB, ownerB],
              [fileA, ownerA],
              [fileC, ownerC],
            ] as const) {
              yield* TestClock.adjust("1 second");
              yield* store.open(file, owner);
              yield* writeWhole(store, file);
              yield* store.close(file);
            }
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerB);
            yield* store.close(fileB);
            const evicted = yield* store.evict(
              { kind: "fit", limit: 2 * SIZE },
              NO_TABS,
            );
            const first = yield* Effect.all(
              [store.read(fileA, 0, SIZE), store.read(fileC, 0, SIZE)],
              { concurrency: 1 },
            );
            const again = yield* store.evict(
              { kind: "fit", limit: SIZE },
              NO_TABS,
            );
            const second = yield* Effect.all(
              [
                store.read(fileC, 0, SIZE),
                store.find(ownerC.attachmentKey),
                store.read(fileB, 0, SIZE),
                store.usage,
              ],
              { concurrency: 1 },
            );
            return [
              [evicted, ...first],
              [again, ...second],
            ] as const;
          }),
        );
        expect(afterFirst).toEqual([
          { freed: SIZE, files: 1, usage: { kept: 0, notKept: 2 * SIZE } },
          Option.none(),
          Option.some(bytesOf(fileC)),
        ]);
        expect(afterSecond).toEqual([
          { freed: SIZE, files: 1, usage: { kept: 0, notKept: SIZE } },
          Option.none(),
          Option.none(),
          Option.some(bytesOf(fileB)),
          { kept: 0, notKept: SIZE },
        ]);
        expect(folder.removals).toEqual([
          dataName(fileA),
          `${fileA.md5}.head`,
          dataName(fileC),
          `${fileC.md5}.head`,
        ]);
      }),
  );

  it.effect(
    "never evicts a file of a kept item and never counts it against the limit",
    () =>
      Effect.gen(function* () {
        const [counted, evicted, read, released] = yield* inStore(
          memoryStoreFolder(),
          (store) =>
            Effect.gen(function* () {
              yield* store.setKept(ownerA.itemKey, true);
              yield* store.open(fileA, ownerA);
              yield* writeWhole(store, fileA);
              yield* store.close(fileA);
              yield* TestClock.adjust("1 second");
              yield* store.open(fileB, ownerB);
              yield* writeWhole(store, fileB);
              yield* store.close(fileB);
              const usage = yield* store.usage;
              const eviction = yield* store.evict(
                { kind: "clear" },
                {
                  open: [],
                },
              );
              yield* store.setKept(ownerA.itemKey, false);
              return [
                usage,
                eviction,
                yield* store.read(fileA, 0, 16),
                yield* store.usage,
              ] as const;
            }),
        );
        expect(counted).toEqual({ kept: SIZE, notKept: SIZE });
        expect(evicted).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: SIZE, notKept: 0 },
        });
        expect(read).toEqual(Option.some(range(fileA, 0, 16)));
        expect(released).toEqual({ kept: 0, notKept: SIZE });
      }),
  );

  it.effect(
    "lists the attachments whose bytes the store holds, with their item and whether a version is whole, and an item goal evicts only that item's files",
    () =>
      Effect.gen(function* () {
        const [held, evicted, after] = yield* inStore(
          memoryStoreFolder(),
          (store) =>
            Effect.gen(function* () {
              yield* store.open(fileA, ownerA);
              yield* writeWhole(store, fileA);
              yield* store.close(fileA);
              yield* store.open(fileB, ownerB);
              yield* writeWhole(store, fileB);
              yield* store.close(fileB);
              yield* store.open(fileC, ownerC);
              yield* store.close(fileC);
              const listed = yield* store.holdings;
              const eviction = yield* store.evict(
                { kind: "item", itemKey: ownerB.itemKey },
                NO_TABS,
              );
              return [listed, eviction, yield* store.holdings] as const;
            }),
        );
        const byKey = (rows: readonly { attachmentKey: string }[]) =>
          rows.toSorted((a, b) =>
            a.attachmentKey.localeCompare(b.attachmentKey),
          );
        expect({
          held: byKey(held),
          evicted,
          after: byKey(after),
        }).toEqual({
          held: [
            {
              attachmentKey: ownerA.attachmentKey,
              itemKey: ownerA.itemKey,
              md5: fileA.md5,
              size: SIZE,
              check: { _tag: "Verified" },
            },
            {
              attachmentKey: ownerB.attachmentKey,
              itemKey: ownerB.itemKey,
              md5: fileB.md5,
              size: SIZE,
              check: { _tag: "Verified" },
            },
          ],
          evicted: { freed: SIZE, files: 1, usage: { kept: 0, notKept: SIZE } },
          after: [
            {
              attachmentKey: ownerA.attachmentKey,
              itemKey: ownerA.itemKey,
              md5: fileA.md5,
              size: SIZE,
              check: { _tag: "Verified" },
            },
          ],
        });
      }),
  );

  it.effect("never evicts the file of an attachment that a tab shows", () =>
    Effect.gen(function* () {
      const [eviction, readA, readB] = yield* inStore(
        memoryStoreFolder(),
        (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.close(fileB);
            return yield* Effect.all(
              [
                store.evict(
                  { kind: "clear" },
                  {
                    open: [ownerA.attachmentKey],
                  },
                ),
                store.read(fileA, 0, SIZE),
                store.read(fileB, 0, SIZE),
              ],
              { concurrency: 1 },
            );
          }),
      );
      expect(eviction).toEqual({
        freed: SIZE,
        files: 1,
        usage: { kept: 0, notKept: SIZE },
      });
      expect(readA).toEqual(Option.some(bytesOf(fileA)));
      expect(readB).toEqual(Option.none());
    }),
  );

  it.effect(
    "counts and evicts the bytes that a write after a drop left with no owner, also after a restart",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const late = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.drop(fileA, "corrupt");
            yield* writeWhole(store, fileA);
            yield* store.setKept(ownerA.itemKey, true);
            return yield* store.usage;
          }),
        );
        const [restarted, eviction, after] = yield* inStore(folder, (store) =>
          Effect.all(
            [
              store.usage,
              store.evict({ kind: "clear" }, { open: [] }),
              store.usage,
            ],
            { concurrency: 1 },
          ),
        );
        expect(late).toEqual({ kept: 0, notKept: SIZE });
        expect(restarted).toEqual({ kept: 0, notKept: SIZE });
        expect(eviction).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: 0, notKept: 0 },
        });
        expect(after).toEqual({ kept: 0, notKept: 0 });
        expect(folder.removals).toContain(dataName(fileA));
      }),
  );

  it.effect(
    "answers the space in use after an eviction as a new count of the folder does",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const eviction = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (const [file, owner] of [
              [fileA, ownerA],
              [fileB, ownerB],
              [fileC, ownerC],
            ] as const) {
              yield* TestClock.adjust("1 second");
              yield* store.open(file, owner);
              yield* writeWhole(store, file);
              yield* store.close(file);
            }
            yield* store.setKept(ownerB.itemKey, true);
            yield* store.usage;
            yield* writeWhole(store, fileC);
            return yield* store.evict(
              { kind: "fit", limit: SIZE },
              {
                open: [],
              },
            );
          }),
        );
        const counted = yield* inStore(folder, (store) => store.usage);
        expect(eviction.usage).toEqual(counted);
        expect(counted).toEqual({ kept: SIZE, notKept: SIZE });
      }),
  );

  it.effect(
    "reads again only the files written since the last count of the space in use",
    () =>
      Effect.gen(function* () {
        const { folder, reads } = countingReads(memoryStoreFolder());
        const counts = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (const [file, owner] of [
              [fileA, ownerA],
              [fileB, ownerB],
              [fileC, ownerC],
            ] as const) {
              yield* store.open(file, owner);
              yield* writeWhole(store, file);
            }
            const first = yield* store.usage;
            reads.length = 0;
            const second = yield* store.usage;
            const unchanged = [...reads];
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerB);
            reads.length = 0;
            const third = yield* store.usage;
            return { first, second, unchanged, third, read: [...reads] };
          }),
        );
        expect(counts.second).toEqual(counts.first);
        expect(counts.third).toEqual(counts.first);
        expect(counts.unchanged).toEqual([]);
        expect(
          counts.read.every(
            (name) => name.startsWith(fileA.md5) || name.startsWith(fileB.md5),
          ),
        ).toBe(true);
        expect(counts.read.some((name) => name.startsWith(fileC.md5))).toBe(
          false,
        );
      }),
  );

  it.effect(
    "keeps the whole file of an attachment while a newer version is in part, and replaces it when the newer one is whole",
    () =>
      Effect.gen(function* () {
        const foundOf = (store: Store) =>
          Effect.map(store.find(ownerA.attachmentKey), (found) =>
            Option.map(found, ({ file }) => file.md5),
          );
        const seen = yield* inStore(memoryStoreFolder(), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerA);
            const part = yield* store.begin(fileB, ownerA);
            yield* store.stage(part, 0, range(fileB, 0, 48));
            const during = {
              found: yield* foundOf(store),
              old: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage,
            };
            yield* store.stage(part, 48, range(fileB, 48, SIZE));
            yield* store.commit(part);
            const after = {
              found: yield* foundOf(store),
              old: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage,
            };
            return { during, after };
          }),
        );
        expect(seen).toEqual({
          during: {
            found: Option.some(fileA.md5),
            old: Option.some(bytesOf(fileA)),
            usage: { kept: 0, notKept: SIZE + 48 },
          },
          after: {
            found: Option.some(fileB.md5),
            old: Option.none(),
            usage: { kept: 0, notKept: SIZE },
          },
        });
      }),
  );

  it.effect(
    "keeps the whole file when the download of a newer version stops, also after a restart, and replaces it at the commit of the next download",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const foundOf = (store: Store) =>
          Effect.map(store.find(ownerA.attachmentKey), (found) =>
            Option.map(found, ({ file }) => file.md5),
          );
        const stopped = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerA);
            const part = yield* store.begin(fileB, ownerA);
            yield* store.stage(part, 0, range(fileB, 0, 32));
            yield* store.discard(part);
            return [yield* foundOf(store), yield* store.read(fileA, 0, SIZE)];
          }),
        );
        const restarted = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            const before = [
              yield* foundOf(store),
              yield* store.read(fileA, 0, SIZE),
            ];
            yield* store.open(fileB, ownerA);
            const part = yield* store.begin(fileB, ownerA);
            yield* store.stage(part, 0, bytesOf(fileB));
            const staged = yield* foundOf(store);
            yield* store.commit(part);
            return {
              before,
              staged,
              after: yield* foundOf(store),
              old: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage,
            };
          }),
        );
        expect({ stopped, restarted }).toEqual({
          stopped: [Option.some(fileA.md5), Option.some(bytesOf(fileA))],
          restarted: {
            before: [Option.some(fileA.md5), Option.some(bytesOf(fileA))],
            staged: Option.some(fileA.md5),
            after: Option.some(fileB.md5),
            old: Option.none(),
            usage: { kept: 0, notKept: SIZE },
          },
        });
      }),
  );

  it.effect(
    "replaces at once a version that is not whole, and keeps the whole file when a third version replaces the newer one",
    () =>
      Effect.gen(function* () {
        const seen = yield* inStore(memoryStoreFolder(), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerA);
            yield* store.open(fileC, ownerA);
            const foundA = yield* store.find(ownerA.attachmentKey);
            const third = {
              found: Option.map(foundA, ({ file }) => file.md5),
              b: yield* store.read(fileB, 0, 16),
              usage: yield* store.usage,
            };
            yield* store.open(fileD, ownerB);
            yield* store.open(fileB, ownerB);
            const foundB = yield* store.find(ownerB.attachmentKey);
            return {
              third,
              partly: {
                found: Option.map(foundB, ({ file }) => file.md5),
                d: yield* store.read(fileD, 0, 16),
              },
            };
          }),
        );
        expect(seen).toEqual({
          third: {
            found: Option.some(fileA.md5),
            b: Option.none(),
            usage: { kept: 0, notKept: SIZE },
          },
          partly: { found: Option.some(fileB.md5), d: Option.none() },
        });
      }),
  );

  it.effect(
    "evicts the older version of a file before any other file, and the newer one stays the attachment's file",
    () =>
      Effect.gen(function* () {
        const seen = yield* inStore(memoryStoreFolder(), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileC, ownerC);
            yield* writeWhole(store, fileC);
            yield* store.close(fileC);
            yield* TestClock.adjust("1 second");
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerA);
            yield* store.close(fileB);
            const evicted = yield* store.evict(
              { kind: "fit", limit: SIZE },
              NO_TABS,
            );
            const found = yield* store.find(ownerA.attachmentKey);
            return {
              evicted,
              found: Option.map(found, ({ file }) => file.md5),
              reads: [
                yield* store.read(fileA, 0, 16),
                yield* store.read(fileB, 0, 16),
                yield* store.read(fileC, 0, 16),
              ].map(Option.isSome),
            };
          }),
        );
        expect(seen).toEqual({
          evicted: {
            freed: SIZE,
            files: 1,
            usage: { kept: 0, notKept: SIZE },
          },
          found: Option.some(fileB.md5),
          reads: [false, false, true],
        });
      }),
  );

  it.effect.each(
    SWAP_POINTS.flatMap(([point, fault]) =>
      (["range write", "commit"] as const).map(
        (path) => [point, path, fault] as const,
      ),
    ),
  )(
    "keeps the newer file readable and owned when a Worker ends %s of a swap through a %s, at an eviction, a find and an open after it",
    ([, path, fault]) =>
      Effect.gen(function* () {
        const base = memoryStoreFolder();
        const { folder, arm } = endingAt(base, fault);
        const ended = yield* Effect.exit(
          inStore(folder, (store) =>
            Effect.gen(function* () {
              yield* store.open(fileC, ownerC);
              yield* writeWhole(store, fileC);
              yield* store.close(fileC);
              yield* TestClock.adjust("1 second");
              yield* store.open(fileA, ownerA);
              yield* writeWhole(store, fileA);
              yield* store.close(fileA);
              yield* store.open(fileB, ownerA);
              if (path === "commit") {
                const part = yield* store.begin(fileB, ownerA);
                yield* store.stage(part, 0, bytesOf(fileB));
                arm();
                yield* store.commit(part);
              } else {
                arm();
                yield* writeWhole(store, fileB);
              }
            }),
          ),
        );
        const seen = yield* inStore(base, (store) =>
          Effect.gen(function* () {
            yield* store.evict({ kind: "fit", limit: SIZE }, NO_TABS);
            const found = yield* store.find(ownerA.attachmentKey);
            const opened = Option.isSome(found)
              ? yield* Effect.asSome(
                  store.open(found.value.file, found.value.owner),
                )
              : Option.none();
            return {
              found: Option.map(found, ({ file, owner }) => [
                file.md5,
                owner.name,
              ]),
              opened,
              current: yield* store.read(fileB, 0, SIZE),
              old: yield* store.read(fileA, 0, SIZE),
              other: yield* store.read(fileC, 0, SIZE),
              usage: yield* store.usage,
              withNoOwner: yield* dataWithNoOwner(base),
            };
          }),
        );
        expect(Exit.isFailure(ended)).toBe(fault !== null);
        expect(seen).toEqual({
          found: Option.some([fileB.md5, ownerA.name]),
          opened: Option.some([{ start: 0, end: SIZE }]),
          current: Option.some(bytesOf(fileB)),
          old: Option.none(),
          other: Option.none(),
          usage: { kept: 0, notKept: SIZE },
          withNoOwner: [],
        });
      }),
  );

  it.effect(
    "keeps the older file while another attachment's record names it, when the newer version of one attachment becomes whole",
    () =>
      Effect.gen(function* () {
        const seen = yield* inStore(memoryStoreFolder(), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileA, ownerB);
            yield* store.close(fileA);
            yield* store.close(fileA);
            yield* store.open(fileB, ownerA);
            yield* writeWhole(store, fileB);
            yield* store.close(fileB);
            const [a, b] = yield* Effect.forEach(
              [ownerA, ownerB],
              ({ attachmentKey }) =>
                Effect.map(store.find(attachmentKey), (found) =>
                  Option.map(found, ({ file }) => file.md5),
                ),
              { concurrency: 1 },
            );
            return {
              a,
              b,
              shared: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage,
            };
          }),
        );
        expect(seen).toEqual({
          a: Option.some(fileB.md5),
          b: Option.some(fileA.md5),
          shared: Option.some(bytesOf(fileA)),
          usage: { kept: 0, notKept: 2 * SIZE },
        });
      }),
  );

  it.effect(
    "makes a newer version that the store holds whole already the attachment's file at its open, and counts the older one no more",
    () =>
      Effect.gen(function* () {
        const seen = yield* inStore(memoryStoreFolder(), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.open(fileB, ownerA);
            return {
              usage: yield* store.usage,
              old: yield* store.read(fileA, 0, SIZE),
            };
          }),
        );
        expect(seen).toEqual({
          usage: { kept: 0, notKept: SIZE },
          old: Option.none(),
        });
      }),
  );

  it.effect("refuses a key that is not a Zotero key", () =>
    Effect.gen(function* () {
      const failures = yield* inStore(memoryStoreFolder(), (store) =>
        Effect.all(
          [
            failure(store.find("../ABCD2345")),
            failure(store.open(fileA, { ...ownerA, itemKey: "x" })),
          ],
          { concurrency: 1 },
        ),
      );
      expect(failures).toEqual(Array(2).fill("StoreFailed"));
    }),
  );

  it.effect("serves calls that arrive together one at a time", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) => writeWhole(store, fileA));
      const reads = yield* inStore(folder, (store) =>
        Effect.all([store.read(fileA, 0, 16), store.read(fileA, 16, 16)], {
          concurrency: "unbounded",
        }),
      );
      expect(reads).toEqual([
        Option.some(range(fileA, 0, 16)),
        Option.some(range(fileA, 16, 32)),
      ]);
    }),
  );

  it.effect(
    "fails with the name of the error the file system threw on a file in use",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const error = yield* inStore(folder, (first) =>
          Effect.andThen(
            Effect.andThen(
              first.open(fileA, ownerA),
              Effect.andThen(
                writeWhole(first, fileA),
                first.read(fileA, 0, 16),
              ),
            ),
            Effect.flip(inStore(folder, (second) => second.read(fileA, 0, 16))),
          ),
        );
        expect(error._tag).toBe("StoreFailed");
        expect(error.message).toMatch(
          /did not open with 0 handles of the store open: NoModificationAllowedError: /u,
        );
        expect(error.errorName).toBe("NoModificationAllowedError");
      }),
  );

  it.effect(
    "gives the page the name and message of the error the file system threw, over the Worker's codec",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const error = yield* inStore(folder, (first) =>
          Effect.andThen(
            Effect.andThen(
              first.open(fileA, ownerA),
              Effect.andThen(
                writeWhole(first, fileA),
                first.read(fileA, 0, 16),
              ),
            ),
            Effect.flip(inStore(folder, (second) => second.read(fileA, 0, 16))),
          ),
        );
        const codec = Schema.toCodecJson(
          Rpc.exitSchema(AttachmentStoreRpc.requests.get("Read")!),
        );
        const wire = yield* Schema.encodeEffect(codec)(Exit.fail(error));
        const received = yield* Schema.decodeEffect(codec)(
          structuredClone(wire),
        );
        const onPage = Exit.findErrorOption(received);
        const cause = Option.getOrUndefined(onPage)?.cause;
        expect(cause).toBeInstanceOf(Error);
        expect(cause).toMatchObject({
          name: "NoModificationAllowedError",
          message:
            "Access Handles cannot be created if there is another open Access Handle",
        });
      }),
  );

  it.effect(
    "finishes an interrupted removal at startup and keeps the other PDF",
    () =>
      Effect.gen(function* () {
        const base = memoryStoreFolder();
        const { folder, arm } = endingAt(base, {
          call: "remove",
          entry: dataName(fileB),
        });
        const guard = { open: [] };
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (const [file, owner] of [
              [fileA, ownerA],
              [fileB, ownerB],
            ] as const) {
              yield* store.open(file, owner);
              yield* writeWhole(store, file);
              yield* store.close(file);
            }
            yield* store.setKept(ownerA.itemKey, true);
            arm();
            yield* Effect.flip(store.evict({ kind: "fit", limit: 0 }, guard));
          }),
        );
        yield* inStore(base, (store) =>
          Effect.gen(function* () {
            const found = yield* store.find(ownerB.attachmentKey);
            expect(found).toEqual(Option.none());
            const fit = yield* store.evict({ kind: "fit", limit: 0 }, guard);
            expect(fit.freed).toBe(0);
            expect(base.contents(dataName(fileB))).toBeUndefined();
            const read = yield* store.read(fileA, 0, SIZE);
            expect(read).toEqual(Option.some(bytesOf(fileA)));
          }),
        );
      }),
  );

  it.effect(
    "counts a file whose head is gone at the length of its data, and a clear removes it",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.andThen(store.open(fileA, ownerA), writeWhole(store, fileA)),
        );
        yield* folder.remove(`${fileA.md5}.head`);
        const [usage, eviction, after] = yield* inStore(folder, (store) =>
          Effect.all(
            [store.usage, store.evict({ kind: "clear" }, NO_TABS), store.usage],
            { concurrency: 1 },
          ),
        );
        expect({
          usage,
          freed: eviction.freed,
          files: eviction.files,
          after,
          left: (yield* folder.names).toSorted(),
        }).toEqual({
          usage: { kept: 0, notKept: SIZE },
          freed: SIZE,
          files: 1,
          after: { kept: 0, notKept: 0 },
          left: ["buffer", "owners"],
        });
      }),
  );

  it.effect(
    "never evicts a file that a source has open in this session until the source closes it, with no tab that names it",
    () =>
      Effect.gen(function* () {
        const [whileOpen, afterOneClose, afterClose] = yield* inStore(
          memoryStoreFolder(),
          (store) =>
            Effect.gen(function* () {
              yield* store.open(fileA, ownerA);
              yield* writeWhole(store, fileA);
              yield* store.open(fileA, ownerA);
              const first = yield* store.evict({ kind: "clear" }, NO_TABS);
              yield* store.close(fileA);
              const second = yield* store.evict({ kind: "clear" }, NO_TABS);
              yield* store.close(fileA);
              const third = yield* store.evict({ kind: "clear" }, NO_TABS);
              return [first.freed, second.freed, third.freed] as const;
            }),
        );
        expect([whileOpen, afterOneClose, afterClose]).toEqual([0, 0, SIZE]);
      }),
  );

  it.effect(
    "clears a file that belongs to no attachment only when no source has it open",
    () =>
      Effect.gen(function* () {
        const [whileOpen, afterClose] = yield* inStore(
          memoryStoreFolder(),
          (store) =>
            Effect.gen(function* () {
              yield* store.open(fileA, ownerA);
              yield* writeWhole(store, fileA);
              yield* store.drop(fileA, "corrupt");
              yield* writeWhole(store, fileA);
              const first = yield* store.evict({ kind: "clear" }, NO_TABS);
              yield* store.close(fileA);
              const second = yield* store.evict({ kind: "clear" }, NO_TABS);
              return [first, second] as const;
            }),
        );
        expect(whileOpen).toEqual({
          freed: 0,
          files: 0,
          usage: { kept: 0, notKept: SIZE },
        });
        expect(afterClose).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: 0, notKept: 0 },
        });
      }),
  );
  it.effect(
    "counts a running whole download on the side of its item, removes none of it in an eviction, and makes it the file at its commit",
    () =>
      Effect.gen(function* () {
        const [counted, evicted, read] = yield* inStore(
          memoryStoreFolder(),
          (store) =>
            Effect.gen(function* () {
              const kept = yield* store.begin(fileA, ownerA);
              yield* store.stage(kept, 0, range(fileA, 0, 32));
              const other = yield* store.begin(fileB, ownerB);
              yield* store.stage(other, 0, range(fileB, 0, 16));
              yield* store.setKept(ownerA.itemKey, true);
              const usage = yield* store.usage;
              yield* store.setKept(ownerA.itemKey, false);
              const eviction = yield* store.evict({ kind: "clear" }, NO_TABS);
              yield* store.stage(kept, 32, range(fileA, 32, SIZE));
              yield* store.commit(kept);
              const whole = yield* store.read(fileA, 0, SIZE);
              return [usage, eviction, whole] as const;
            }),
        );
        expect({ counted, evicted, read }).toEqual({
          counted: { kept: 32, notKept: 16 },
          evicted: { freed: 0, files: 0, usage: { kept: 0, notKept: 48 } },
          read: Option.some(bytesOf(fileA)),
        });
      }),
  );
});

describe("the handles of the file store", () => {
  it.effect(
    "opens, writes and closes 300 files, then counts, evicts and opens one more, with at most 2 handles open at a time",
    () =>
      Effect.gen(function* () {
        const handles = cappedHandles(memoryStoreFolder(), WEBKIT_HANDLES);
        const counted = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            yield* storeEach(store, stored);
            return yield* store.usage;
          }),
        );
        const afterStart = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            const usage = yield* store.usage;
            const eviction = yield* store.evict(
              { kind: "fit", limit: 100 * 16 },
              NO_TABS,
            );
            const next = fileOf(FILES);
            const presence = yield* store.open(next, ownerOf(FILES));
            yield* writeWhole(store, next);
            const read = yield* store.read(next, 0, 16);
            const whileOpen = handles.open();
            yield* store.close(next);
            return { usage, eviction, presence, read, whileOpen };
          }),
        );
        expect({
          counted,
          ...afterStart,
          openAtEnd: handles.open(),
          peak: handles.peak(),
        }).toEqual({
          counted: { kept: 0, notKept: FILES * 16 },
          usage: { kept: 0, notKept: FILES * 16 },
          eviction: {
            freed: 200 * 16,
            files: 200,
            usage: { kept: 0, notKept: 100 * 16 },
          },
          presence: [],
          read: Option.some(range(fileOf(FILES), 0, 16)),
          whileOpen: 1,
          openAtEnd: 0,
          peak: 1,
        });
      }),
  );

  it.effect("closes the part of a discarded download and removes it", () =>
    Effect.gen(function* () {
      const handles = cappedHandles(memoryStoreFolder(), WEBKIT_HANDLES);
      const whileOpen = yield* inStore(handles.folder, (store) =>
        Effect.gen(function* () {
          const part = yield* store.begin(fileA, ownerA);
          yield* store.stage(part, 0, range(fileA, 0, 16));
          yield* store.discard(part);
          return handles.open();
        }),
      );
      expect({
        whileOpen,
        names: yield* handles.folder.names,
      }).toEqual({ whileOpen: 0, names: ["buffer", "owners"] });
    }),
  );

  it.effect(
    "leaves a file whose open the file system refused out of use, so its handle closes and an eviction clears it",
    () =>
      Effect.gen(function* () {
        const handles = cappedHandles(memoryStoreFolder(), 2);
        const result = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
            const part = yield* store.begin(fileB, ownerB);
            const another = yield* store.begin(fileC, ownerC);
            const opened = yield* Effect.exit(store.open(fileA, ownerA));
            yield* store.discard(another);
            yield* store.discard(part);
            const afterOpen = handles.open();
            const eviction = yield* store.evict({ kind: "clear" }, NO_TABS);
            return { opened: Exit.isFailure(opened), afterOpen, eviction };
          }),
        );
        expect(result).toEqual({
          opened: true,
          afterOpen: 0,
          eviction: { freed: SIZE, files: 1, usage: { kept: 0, notKept: 0 } },
        });
      }),
  );

  it.effect(
    "names the handles of the store that were open when the file system refused one, in the error the page receives",
    () =>
      Effect.gen(function* () {
        const handles = cappedHandles(memoryStoreFolder(), 2);
        const error = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.begin(fileB, ownerB);
            yield* store.begin(fileC, ownerC);
            return yield* Effect.flip(store.usage);
          }),
        );
        const codec = Schema.toCodecJson(
          Rpc.exitSchema(AttachmentStoreRpc.requests.get("Usage")!),
        );
        const wire = yield* Schema.encodeEffect(codec)(Exit.fail(error));
        const received = yield* Schema.decodeEffect(codec)(
          structuredClone(wire),
        );
        const onPage = Option.getOrUndefined(Exit.findErrorOption(received));
        expect(onPage?.message).toMatch(
          /did not open with 2 handles of the store open: UnknownError: Invalid platform file handle$/u,
        );
        expect({
          errorName: onPage?.errorName,
          openAtEnd: handles.open(),
        }).toEqual({ errorName: "UnknownError", openAtEnd: 0 });
      }),
  );
});

const dataNames = (folder: StoreFolder) =>
  Effect.map(folder.names, (names) =>
    names.filter((name) => parseEntryName(name)?.kind === "data"),
  );

const slowed = (base: StoreFolder): StoreFolder => {
  const later = <A, E>(call: Effect.Effect<A, E>) =>
    Effect.andThen(Effect.sleep("1 millis"), call);
  return {
    names: later(base.names),
    entries: later(
      Effect.map(base.entries, (listed) =>
        listed.map((entry) => ({ ...entry, file: later(entry.file) })),
      ),
    ),
    open: (name, mode) => later(base.open(name, mode)),
    remove: (name) => later(base.remove(name)),
    move: (from, to) => later(base.move(from, to)),
  };
};

const inMilliseconds = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    let waits = 0;
    while (fiber.pollUnsafe() === undefined) {
      yield* TestClock.adjust("1 millis");
      waits += 1;
    }
    return { value: yield* Fiber.join(fiber), waits };
  });

const heldReads = (base: StoreFolder) => {
  const gate = Deferred.makeUnsafe<void>();
  const reached = Deferred.makeUnsafe<void>();
  const folder: StoreFolder = {
    ...base,
    entries: Effect.map(base.entries, (listed) =>
      listed.map((entry) => ({
        ...entry,
        file: Effect.gen(function* () {
          const taken = yield* entry.file;
          const bytes = yield* Effect.promise(() => taken.arrayBuffer());
          Deferred.doneUnsafe(reached, Exit.void);
          yield* Deferred.await(gate);
          return {
            size: bytes.byteLength,
            arrayBuffer: () => Promise.resolve(bytes),
          };
        }),
      })),
    ),
  };
  return {
    folder,
    reached: Deferred.await(reached),
    release: Deferred.succeed(gate, undefined),
  };
};

describe("the count of the file store", () => {
  it.effect(
    "counts 300 stored files after a start with at most 30 calls of the store waited for one after another",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) => storeEach(store, stored));
        const { value, waits } = yield* inMilliseconds(
          inStore(slowed(folder), (store) => store.usage),
        );
        expect(value).toEqual({ kept: 0, notKept: FILES * 16 });
        expect(waits).toBeLessThanOrEqual(30);
      }),
  );

  it.effect(
    "counts 300 stored files with at most 64 reads of the folder at once",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) => storeEach(store, stored));
        let reading = 0;
        let most = 0;
        const base = slowed(folder);
        const counted: StoreFolder = {
          ...base,
          entries: Effect.map(base.entries, (listed) =>
            listed.map((entry) => ({
              ...entry,
              file: Effect.suspend(() => {
                most = Math.max(most, ++reading);
                return Effect.ensuring(
                  entry.file,
                  Effect.sync(() => reading--),
                );
              }),
            })),
          ),
        };
        const { value } = yield* inMilliseconds(
          inStore(counted, (store) => store.usage),
        );
        expect({ value, most }).toEqual({
          value: { kept: 0, notKept: FILES * 16 },
          most: 64,
        });
      }),
  );

  it.effect("serves a read of a stored page and an open while it counts", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.andThen(storeEach(store, stored), writeWhole(store, fileA)),
      );
      const { value } = yield* inMilliseconds(
        inStore(slowed(folder), (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            const counting = yield* Effect.forkChild(store.usage);
            yield* Effect.sleep("1 millis");
            const read = yield* store.read(fileA, 0, 16);
            const presence = yield* store.open(fileB, ownerB);
            const countedFirst = counting.pollUnsafe() !== undefined;
            const usage = yield* Fiber.join(counting);
            return { read, presence, countedFirst, usage };
          }),
        ),
      );
      expect(value).toEqual({
        read: Option.some(range(fileA, 0, 16)),
        presence: [],
        countedFirst: false,
        usage: { kept: 0, notKept: FILES * 16 + SIZE },
      });
    }),
  );

  it.effect(
    "counts as a full count when a read with no handle fails, by reading again with the store's handles",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* storeEach(store, [0, 1]);
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
          }),
        );
        const refused: StoreFolder = {
          ...folder,
          entries: Effect.map(folder.entries, (listed) =>
            listed.map((entry) => ({
              ...entry,
              file: Effect.fail(
                storeFailed(
                  new DOMException("The file changed", "NotReadableError"),
                ),
              ),
            })),
          ),
        };
        const usage = yield* inStore(refused, (store) =>
          Effect.andThen(store.setKept(ownerA.itemKey, true), store.usage),
        );
        expect(usage).toEqual({ kept: SIZE, notKept: 2 * 16 });
      }),
  );

  it.effect(
    "keeps what the store wrote while it counted over what the count read: a kept attachment's newer file, a new kept attachment, the new size of a file",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.close(fileB);
          }),
        );
        const held = heldReads(folder);
        const eviction = yield* inStore(held.folder, (store) =>
          Effect.gen(function* () {
            const clearing = yield* Effect.forkChild(
              store.evict({ kind: "clear" }, { open: [] }),
            );
            yield* held.reached;
            yield* store.setKept(ownerA.itemKey, true);
            yield* store.setKept(ownerC.itemKey, true);
            yield* store.open(fileC, ownerA);
            yield* writeWhole(store, fileC);
            yield* store.close(fileC);
            yield* store.open(fileD, ownerC);
            yield* writeWhole(store, fileD);
            yield* store.close(fileD);
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.close(fileB);
            yield* held.release;
            return yield* Fiber.join(clearing);
          }),
        );
        expect({ eviction, data: yield* dataNames(folder) }).toEqual({
          eviction: {
            freed: SIZE,
            files: 1,
            usage: { kept: SIZE * 2, notKept: 0 },
          },
          data: [fileC, fileD].map(dataName),
        });
      }),
  );

  it.effect(
    "serves an open that arrives while an eviction decides after the eviction's removals, so a file that a kept item opens meanwhile is never named as held and then removed",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const gate = Deferred.makeUnsafe<void>();
        const reached = Deferred.makeUnsafe<void>();
        let armed = false;
        const held: StoreFolder = {
          ...folder,
          open: (name, mode) =>
            armed && name === dataName(fileA)
              ? Effect.andThen(
                  Effect.suspend(() => {
                    armed = false;
                    Deferred.doneUnsafe(reached, Exit.void);
                    return Deferred.await(gate);
                  }),
                  folder.open(name, mode),
                )
              : folder.open(name, mode),
        };
        const seen = yield* inStore(held, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* store.close(fileA);
            yield* store.setKept(ownerB.itemKey, true);
            armed = true;
            const clearing = yield* Effect.forkChild(
              store.evict({ kind: "clear" }, { open: [] }),
            );
            yield* Deferred.await(reached);
            const opening = yield* Effect.forkChild(store.open(fileA, ownerB));
            yield* Effect.yieldNow;
            yield* Deferred.succeed(gate, undefined);
            const eviction = yield* Fiber.join(clearing);
            const presence = yield* Fiber.join(opening);
            const read = yield* store.read(fileA, 0, 16);
            return { eviction: eviction.files, presence, read };
          }),
        );
        expect(seen).toEqual({
          eviction: 1,
          presence: [],
          read: Option.none(),
        });
      }),
  );

  it.effect(
    "evicts files opened at the same moment in the order of the folder, as a count with handles did",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) => storeEach(store, [0, 1]));
        const left = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* storeEach(store, [2]);
            yield* store.evict({ kind: "fit", limit: 16 }, NO_TABS);
            return yield* dataNames(folder);
          }),
        );
        expect(left).toEqual([dataName(fileOf(2))]);
      }),
  );
});

it.effect(
  "consumes verified history only for the matching size, once across restarts",
  () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          yield* store.open(fileA, ownerA);
          yield* writeWhole(store, fileA);
        }),
      );
      const events: number[] = [];
      const different = { ...fileA, size: fileA.size + 1 };
      for (let restart = 0; restart < 2; restart++)
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            store.invalidations.add(({ size }) => events.push(size));
            yield* store.invalidate(different, { _tag: "Unknown" });
            yield* store.drop(different, "corrupt");
            yield* store.invalidate(fileA, { _tag: "Unknown" });
          }),
        );
      expect(events).toEqual([fileA.size]);
      expect(folder.contents(dataName(fileA))).toEqual(bytesOf(fileA));
    }),
);

it.effect(
  "routes a locator rejection to a preview before the first verified download",
  () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      yield* store.open(fileA, ownerA);
      const events: FileIdentity[] = [];
      store.invalidations.add((file) => events.push(file));
      const named = { md5: fileA.md5, size: null };
      yield* store.invalidate(named, { _tag: "Unknown" });
      expect(events).toEqual([]);
      yield* store.invalidate(named, { _tag: "Rejected", reason: "md5" });
      expect(events).toEqual([fileA]);
    }),
);

it.effect.each(["find", "holdings"] as const)(
  "rejects a readable wrong-size header against the persisted identity on %s after worker takeover",
  (operation) =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          yield* store.open(fileA, ownerA);
          yield* writeWhole(store, fileA);
        }),
      );
      const name = entryName({ kind: "head", md5: fileA.md5 });
      const opened = yield* folder.open(name, "existing");
      const head = Option.getOrThrow(opened);
      head.write(encodeHead({ size: fileA.size + 1, openedAt: 1 }), { at: 0 });
      head.flush();
      head.close();
      yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          const rejected = { _tag: "Rejected", reason: "size" };
          const events: unknown[] = [];
          store.invalidations.add((file, check) =>
            events.push({ file, check }),
          );
          if (operation === "find") {
            const found = yield* store.find(ownerA.attachmentKey);
            expect(found).toEqual(Option.none());
          } else {
            const held = yield* store.holdings;
            expect(held).toMatchObject([{ ...fileA, check: rejected }]);
          }
          expect(events).toEqual([{ file: fileA, check: rejected }]);
          const inventory = decodeInventory(folder.contents("owners")!);
          expect(
            inventory &&
              "statuses" in inventory &&
              inventory.statuses.get(fileA.md5),
          ).toEqual({ size: fileA.size, check: rejected });
        }),
      );
    }),
);
