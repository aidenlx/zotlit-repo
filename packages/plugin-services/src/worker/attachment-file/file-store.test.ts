import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Option, Schema } from "effect";
import { Rpc } from "effect/rpc";
import { TestClock } from "effect/testing";

import { makeFileStore, storeFailed } from "./file-store.ts";
import type { StoreFile, StoreFolder } from "./layout.ts";
import {
  decodeOwner,
  encodeOwner,
  parseEntryName,
  ZoteroKey,
} from "./layout.ts";
import { AttachmentStoreRpc } from "./rpc.ts";
import type { FileIdentity } from "./source.ts";
import { Md5 } from "./source.ts";
import type { AttachmentStore, EvictionGuard, StoreFailed } from "./store.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";

type Store = AttachmentStore["Service"];

const md5 = Schema.decodeSync(Md5);
const SIZE = 64;
const fileA: FileIdentity = { md5: md5("a".repeat(32)), size: SIZE };
const fileB: FileIdentity = { md5: md5("b".repeat(32)), size: SIZE };
const fileC: FileIdentity = { md5: md5("c".repeat(32)), size: SIZE };
const fileD: FileIdentity = { md5: md5("d".repeat(32)), size: SIZE };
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

const bytesOf = (file: FileIdentity) =>
  Uint8Array.from(
    { length: file.size },
    (_, i) => (i * 7 + file.md5.charCodeAt(0)) & 255,
  );

const range = (file: FileIdentity, start: number, end: number) =>
  bytesOf(file).slice(start, end);

const inStore = <A, E>(
  folder: StoreFolder,
  run: (store: Store) => Effect.Effect<A, E>,
) =>
  Effect.scoped(Effect.flatMap(makeFileStore(folder), (store) => run(store)));

const writeRange = (store: Store, file: FileIdentity, start: number) =>
  store.write(file, start, range(file, start, start + 16));

const writeWhole = (store: Store, file: FileIdentity) =>
  Effect.forEach([0, 16, 32, 48], (start) => writeRange(store, file, start), {
    concurrency: 1,
    discard: true,
  });

const NOTHING_KEPT: EvictionGuard = { keptItems: [], open: [] };

const countingReads = (folder: MemoryStoreFolder) => {
  const reads: string[] = [];
  const counted = (name: string, file: StoreFile): StoreFile => ({
    ...file,
    getSize: () => {
      reads.push(name);
      return file.getSize();
    },
    read: (buffer, options) => {
      reads.push(name);
      return file.read(buffer, options);
    },
  });
  const wrapped: StoreFolder = {
    names: folder.names,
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

const OWNER_A = `${ownerA.attachmentKey}.owner`;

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
    { call: "remove", entry: `${fileA.md5}.ranges` },
  ],
  [
    "between the removals of the older file",
    { call: "remove", entry: fileA.md5 },
  ],
  ["between the removal and the record", { call: "create", entry: OWNER_A }],
  [
    "inside the md5 of the record",
    { call: "write", entry: OWNER_A, lands: fileB.md5.length / 2 },
  ],
  [
    "inside the name of the record",
    {
      call: "write",
      entry: OWNER_A,
      lands: fileB.md5.length + ownerA.itemKey.length + 1,
    },
  ],
  [
    "between the write of the record and its truncate",
    { call: "truncate", entry: OWNER_A },
  ],
  ["after the record", null],
];

const dataWithNoOwner = (folder: MemoryStoreFolder) =>
  Effect.map(folder.names, (names) => {
    const named = new Set<string | null>(
      names.flatMap((name) => {
        const bytes = name.endsWith(".owner")
          ? folder.contents(name)
          : undefined;
        const record = bytes === undefined ? null : decodeOwner(bytes);
        return record === null ? [] : [record.md5, record.newerInPart];
      }),
    );
    return names.filter(
      (name) => parseEntryName(name)?.kind === "data" && !named.has(name),
    );
  });

describe("the file store", () => {
  it.effect("reads ranges written out of order back as the file", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) =>
        Effect.gen(function* () {
          yield* store.open(fileA, ownerA);
          for (const start of [32, 0, 48, 16])
            yield* writeRange(store, fileA, start);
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

  it.effect("answers None for a read that spans a gap", () =>
    Effect.gen(function* () {
      const reads = yield* inStore(memoryStoreFolder(), (store) =>
        Effect.gen(function* () {
          yield* writeRange(store, fileA, 0);
          yield* writeRange(store, fileA, 32);
          return yield* Effect.all(
            [
              store.read(fileA, 8, 32),
              store.read(fileA, 0, 16),
              store.read(fileA, 32, 16),
            ],
            { concurrency: 1 },
          );
        }),
      );
      expect(reads).toEqual([
        Option.none(),
        Option.some(range(fileA, 0, 16)),
        Option.some(range(fileA, 32, 48)),
      ]);
    }),
  );

  it.effect("leaves the same presence after the same write twice", () =>
    Effect.gen(function* () {
      const [presence, read, usage] = yield* inStore(
        memoryStoreFolder(),
        (store) =>
          Effect.gen(function* () {
            yield* writeRange(store, fileA, 16);
            yield* writeRange(store, fileA, 16);
            return yield* Effect.all(
              [
                store.open(fileA, ownerA),
                store.read(fileA, 16, 16),
                store.usage([]),
              ],
              { concurrency: 1 },
            );
          }),
      );
      expect(presence).toEqual([{ start: 16, end: 32 }]);
      expect(read).toEqual(Option.some(range(fileA, 16, 32)));
      expect(usage).toEqual({ kept: 0, notKept: 16 });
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

  it.effect(
    "ignores a torn range record and appends after the whole ones",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.andThen(
            writeRange(store, fileA, 0),
            writeRange(store, fileA, 16),
          ),
        );
        folder.tear(`${fileA.md5}.ranges`, 5);
        const [presence, torn, later, first] = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            const opened = yield* store.open(fileA, ownerA);
            const tornRead = yield* store.read(fileA, 16, 16);
            yield* writeRange(store, fileA, 48);
            return [
              opened,
              tornRead,
              yield* store.read(fileA, 48, 16),
              yield* store.read(fileA, 0, 16),
            ] as const;
          }),
        );
        expect(presence).toEqual([{ start: 0, end: 16 }]);
        expect(torn).toEqual(Option.none());
        expect(later).toEqual(Option.some(range(fileA, 48, 64)));
        expect(first).toEqual(Option.some(range(fileA, 0, 16)));
      }),
  );

  it.effect("counts a range only up to the length of the data file", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* inStore(folder, (store) => writeWhole(store, fileA));
      folder.tear(fileA.md5, 8);
      const [presence, tail] = yield* inStore(folder, (store) =>
        Effect.all([store.open(fileA, ownerA), store.read(fileA, 48, 16)], {
          concurrency: 1,
        }),
      );
      expect(presence).toEqual([{ start: 0, end: SIZE - 8 }]);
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
          yield* writeRange(store, fileA, 16);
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
        folder.tear(`${ownerA.attachmentKey}.owner`, 1);
        const torn = yield* inStore(folder, (store) =>
          store.find(ownerA.attachmentKey),
        );
        expect(torn).toEqual(Option.none());
      }),
  );

  it.effect(
    "drops the bytes of a file and each attachment that names it, and keeps the others",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const [found, readA, readB] = yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* store.open(fileA, { ...ownerC, name: "copy.pdf" });
            yield* writeWhole(store, fileA);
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
              NOTHING_KEPT,
            );
            const first = yield* Effect.all(
              [store.read(fileA, 0, SIZE), store.read(fileC, 0, SIZE)],
              { concurrency: 1 },
            );
            const again = yield* store.evict(
              { kind: "fit", limit: SIZE },
              NOTHING_KEPT,
            );
            const second = yield* Effect.all(
              [
                store.read(fileC, 0, SIZE),
                store.find(ownerC.attachmentKey),
                store.read(fileB, 0, SIZE),
                store.usage([]),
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
          `${fileA.md5}.ranges`,
          fileA.md5,
          `${fileA.md5}.head`,
          `${ownerA.attachmentKey}.owner`,
          `${fileC.md5}.ranges`,
          fileC.md5,
          `${fileC.md5}.head`,
          `${ownerC.attachmentKey}.owner`,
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
              const kept = [ownerA.itemKey];
              yield* store.open(fileA, ownerA);
              yield* writeRange(store, fileA, 0);
              yield* store.close(fileA);
              yield* TestClock.adjust("1 second");
              yield* store.open(fileB, ownerB);
              yield* writeWhole(store, fileB);
              yield* store.close(fileB);
              const usage = yield* store.usage(kept);
              const eviction = yield* store.evict(
                { kind: "clear" },
                {
                  keptItems: kept,
                  open: [],
                },
              );
              return [
                usage,
                eviction,
                yield* store.read(fileA, 0, 16),
                yield* store.usage([]),
              ] as const;
            }),
        );
        expect(counted).toEqual({ kept: 16, notKept: SIZE });
        expect(evicted).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: 16, notKept: 0 },
        });
        expect(read).toEqual(Option.some(range(fileA, 0, 16)));
        expect(released).toEqual({ kept: 0, notKept: 16 });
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
                    keptItems: [],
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
            yield* store.drop(fileA);
            yield* writeRange(store, fileA, 32);
            return yield* store.usage([ownerA.itemKey]);
          }),
        );
        const [restarted, eviction, after] = yield* inStore(folder, (store) =>
          Effect.all(
            [
              store.usage([ownerA.itemKey]),
              store.evict(
                { kind: "clear" },
                { keptItems: [ownerA.itemKey], open: [] },
              ),
              store.usage([]),
            ],
            { concurrency: 1 },
          ),
        );
        expect(late).toEqual({ kept: 0, notKept: 16 });
        expect(restarted).toEqual({ kept: 0, notKept: 16 });
        expect(eviction).toEqual({
          freed: 16,
          files: 1,
          usage: { kept: 0, notKept: 0 },
        });
        expect(after).toEqual({ kept: 0, notKept: 0 });
        expect(folder.removals).toContain(fileA.md5);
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
              yield* writeRange(store, file, 0);
              yield* writeRange(store, file, 32);
              yield* store.close(file);
            }
            yield* store.usage([]);
            yield* writeRange(store, fileC, 16);
            return yield* store.evict(
              { kind: "fit", limit: 50 },
              {
                keptItems: [ownerB.itemKey],
                open: [],
              },
            );
          }),
        );
        const counted = yield* inStore(folder, (store) =>
          store.usage([ownerB.itemKey]),
        );
        expect(eviction.usage).toEqual(counted);
        expect(counted).toEqual({ kept: 32, notKept: 48 });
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
            const first = yield* store.usage([]);
            reads.length = 0;
            const second = yield* store.usage([]);
            const unchanged = [...reads];
            yield* writeRange(store, fileA, 0);
            yield* store.open(fileB, ownerB);
            reads.length = 0;
            const third = yield* store.usage([]);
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
            for (const start of [0, 16, 32])
              yield* writeRange(store, fileB, start);
            const during = {
              found: yield* foundOf(store),
              old: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage([]),
            };
            yield* writeRange(store, fileB, 48);
            const after = {
              found: yield* foundOf(store),
              old: yield* store.read(fileA, 0, SIZE),
              usage: yield* store.usage([]),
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
              usage: yield* store.usage([]),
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
            yield* writeRange(store, fileB, 0);
            yield* store.open(fileC, ownerA);
            yield* writeRange(store, fileC, 0);
            const foundA = yield* store.find(ownerA.attachmentKey);
            const third = {
              found: Option.map(foundA, ({ file }) => file.md5),
              b: yield* store.read(fileB, 0, 16),
              usage: yield* store.usage([]),
            };
            yield* store.open(fileD, ownerB);
            yield* writeRange(store, fileD, 0);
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
            usage: { kept: 0, notKept: SIZE + 16 },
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
            yield* writeRange(store, fileB, 0);
            yield* store.close(fileB);
            const evicted = yield* store.evict(
              { kind: "fit", limit: SIZE + 16 },
              NOTHING_KEPT,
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
            usage: { kept: 0, notKept: SIZE + 16 },
          },
          found: Option.some(fileB.md5),
          reads: [false, true, true],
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
                for (const start of [0, 16, 32])
                  yield* writeRange(store, fileB, start);
                arm();
                yield* writeRange(store, fileB, 48);
              }
            }),
          ),
        );
        const seen = yield* inStore(base, (store) =>
          Effect.gen(function* () {
            yield* store.evict({ kind: "fit", limit: SIZE }, NOTHING_KEPT);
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
              usage: yield* store.usage([]),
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
              usage: yield* store.usage([]),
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
              usage: yield* store.usage([]),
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
              writeRange(first, fileA, 0),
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
              writeRange(first, fileA, 0),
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
    "keeps a file with no owner record, or a torn one, out of an eviction to the limit, and counts it as not kept",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            yield* writeWhole(store, fileD);
            yield* store.open(fileA, ownerA);
            yield* writeWhole(store, fileA);
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
          }),
        );
        folder.tear(`${ownerA.attachmentKey}.owner`, 1);
        const [usage, eviction, ...held] = yield* inStore(folder, (store) =>
          Effect.all(
            [
              store.usage([ownerA.itemKey]),
              store.evict(
                { kind: "fit", limit: SIZE },
                {
                  keptItems: [ownerA.itemKey],
                  open: [ownerA.attachmentKey],
                },
              ),
              Effect.map(store.read(fileD, 0, SIZE), (read) =>
                Option.isSome(read),
              ),
              Effect.map(store.read(fileA, 0, SIZE), (read) =>
                Option.isSome(read),
              ),
              Effect.map(store.read(fileB, 0, SIZE), (read) =>
                Option.isSome(read),
              ),
            ],
            { concurrency: 1 },
          ),
        );
        expect(usage).toEqual({ kept: 0, notKept: 3 * SIZE });
        expect(eviction).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: 0, notKept: 2 * SIZE },
        });
        expect(held).toEqual([true, true, false]);
      }),
  );

  it.effect(
    "counts a file whose range log is gone at the length of its data, and a clear removes it",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.andThen(store.open(fileA, ownerA), writeWhole(store, fileA)),
        );
        yield* folder.remove(`${fileA.md5}.ranges`);
        const [usage, eviction, after] = yield* inStore(folder, (store) =>
          Effect.all(
            [
              store.usage([]),
              store.evict({ kind: "clear" }, NOTHING_KEPT),
              store.usage([]),
            ],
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
          left: ["index", "journal"],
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
              const first = yield* store.evict({ kind: "clear" }, NOTHING_KEPT);
              yield* store.close(fileA);
              const second = yield* store.evict(
                { kind: "clear" },
                NOTHING_KEPT,
              );
              yield* store.close(fileA);
              const third = yield* store.evict({ kind: "clear" }, NOTHING_KEPT);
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
              yield* store.drop(fileA);
              yield* writeRange(store, fileA, 32);
              const first = yield* store.evict({ kind: "clear" }, NOTHING_KEPT);
              yield* store.close(fileA);
              const second = yield* store.evict(
                { kind: "clear" },
                NOTHING_KEPT,
              );
              return [first, second] as const;
            }),
        );
        expect(whileOpen).toEqual({
          freed: 0,
          files: 0,
          usage: { kept: 0, notKept: 16 },
        });
        expect(afterClose).toEqual({
          freed: 16,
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
              const usage = yield* store.usage([ownerA.itemKey]);
              const eviction = yield* store.evict(
                { kind: "clear" },
                NOTHING_KEPT,
              );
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
  const md5Of = (i: number) => md5(i.toString(16).padStart(32, "0"));
  const keyOf = (i: number, letter: string) =>
    `${letter}${String(i).padStart(3, "0").replaceAll("0", "Z").replaceAll("1", "Y")}2345`;
  const fileOf = (i: number): FileIdentity => ({ md5: md5Of(i), size: SIZE });
  const ownerOf = (i: number) => ({
    attachmentKey: keyOf(i, "A"),
    itemKey: keyOf(i, "I"),
    name: `${i}.pdf`,
  });
  const FILES = 300;
  const stored = Array.from({ length: FILES }, (_, i) => i);

  it.effect(
    "opens, writes and closes 300 files, then counts, evicts and opens one more, with at most 2 handles open at a time",
    () =>
      Effect.gen(function* () {
        const handles = cappedHandles(memoryStoreFolder(), WEBKIT_HANDLES);
        const counted = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            for (const i of stored) {
              yield* store.open(fileOf(i), ownerOf(i));
              yield* writeRange(store, fileOf(i), 0);
              yield* store.close(fileOf(i));
            }
            return yield* store.usage([]);
          }),
        );
        const afterStart = yield* inStore(handles.folder, (store) =>
          Effect.gen(function* () {
            const usage = yield* store.usage([]);
            const eviction = yield* store.evict(
              { kind: "fit", limit: 100 * 16 },
              NOTHING_KEPT,
            );
            const next = fileOf(FILES);
            const presence = yield* store.open(next, ownerOf(FILES));
            yield* writeRange(store, next, 0);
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
          peak: 2,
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
      }).toEqual({ whileOpen: 0, names: [] });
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
            yield* writeRange(store, fileA, 0);
            yield* store.close(fileA);
            const part = yield* store.begin(fileB, ownerB);
            const opened = yield* Effect.exit(store.open(fileA, ownerA));
            yield* store.discard(part);
            const afterOpen = handles.open();
            const eviction = yield* store.evict(
              { kind: "clear" },
              NOTHING_KEPT,
            );
            return { opened: Exit.isFailure(opened), afterOpen, eviction };
          }),
        );
        expect(result).toEqual({
          opened: true,
          afterOpen: 0,
          eviction: { freed: 16, files: 1, usage: { kept: 0, notKept: 0 } },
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
            yield* writeRange(store, fileA, 0);
            yield* store.begin(fileB, ownerB);
            return yield* Effect.flip(store.usage([]));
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

const KEY_LETTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

const keyOf = (i: number) =>
  Array.from(
    { length: 8 },
    (_, place) =>
      KEY_LETTERS[
        Math.floor(i / KEY_LETTERS.length ** place) % KEY_LETTERS.length
      ],
  ).join("");

const manyFile = (i: number) => ({
  file: { md5: md5(i.toString(16).padStart(32, "0")), size: SIZE },
  owner: {
    attachmentKey: keyOf(i),
    itemKey: keyOf(i + 100_000),
    name: `${i}.pdf`,
  },
});

const COUNT_ENTRIES = ["index", "journal"];
const OWNER_C_ITEM = Schema.decodeSync(ZoteroKey)(ownerC.itemKey);
const KEPT_ITEM = Schema.decodeSync(ZoteroKey)("KEPT2345");

const openings = (base: StoreFolder) => {
  const opened: string[] = [];
  const folder: StoreFolder = {
    names: base.names,
    remove: (name) => base.remove(name),
    move: (from, to) => base.move(from, to),
    open: (name, mode) =>
      Effect.suspend(() => {
        opened.push(name);
        return base.open(name, mode);
      }),
  };
  return { folder, opened };
};

const copyOf = (source: MemoryStoreFolder, leave: readonly string[]) =>
  Effect.gen(function* () {
    const copy = memoryStoreFolder();
    for (const name of yield* source.names) {
      const bytes = source.contents(name);
      if (bytes === undefined || leave.includes(name)) continue;
      const file = yield* Effect.flatMap(copy.open(name, "create"), (opened) =>
        Effect.fromOption(opened),
      );
      file.write(bytes, { at: 0 });
      file.close();
    }
    return copy;
  });

interface CountQuery {
  readonly keptItems: readonly string[];
  readonly limit: number;
}

const countOf = (folder: StoreFolder, { keptItems, limit }: CountQuery) =>
  inStore(folder, (store) =>
    Effect.gen(function* () {
      const usage = yield* store.usage(keptItems);
      const eviction = yield* store.evict(
        { kind: "fit", limit },
        { keptItems, open: [] },
      );
      const left = (yield* folder.names)
        .filter((name) => !COUNT_ENTRIES.includes(name))
        .toSorted();
      return { usage, eviction, left };
    }),
  );

const countBesideTruth = (
  folder: StoreFolder,
  source: MemoryStoreFolder,
  query: CountQuery,
) =>
  Effect.gen(function* () {
    const copy = yield* copyOf(source, COUNT_ENTRIES);
    const counted = yield* countOf(folder, query);
    const truth = yield* countOf(copy, query);
    return { counted, truth };
  });

const endingAtStep = (base: StoreFolder, at: number | null) => {
  const steps: string[] = [];
  let ended = false;
  const end = () => new Error("The Worker ended");
  const step = (what: string) => {
    if (ended) return true;
    if (steps.push(what) - 1 === at) ended = true;
    return ended;
  };
  const handle = (name: string, file: StoreFile): StoreFile => ({
    getSize: () => {
      if (ended) throw end();
      return file.getSize();
    },
    read: (buffer, options) => {
      if (ended) throw end();
      return file.read(buffer, options);
    },
    write: (buffer, options) => {
      if (!step(`write ${name}`)) return file.write(buffer, options);
      if (steps.length - 1 === at)
        file.write(buffer.subarray(0, buffer.byteLength >> 1), options);
      throw end();
    },
    truncate: (size) => {
      if (step(`truncate ${name}`)) throw end();
      file.truncate(size);
    },
    flush: () => {
      if (ended) throw end();
      file.flush();
    },
    close: () => file.close(),
  });
  const folder: StoreFolder = {
    names: Effect.suspend(() =>
      ended ? Effect.fail(storeFailed(end())) : base.names,
    ),
    open: (name, mode) =>
      Effect.suspend(() =>
        ended || (mode === "create" && step(`create ${name}`))
          ? Effect.fail(storeFailed(end()))
          : Effect.map(
              base.open(name, mode),
              Option.map((file) => handle(name, file)),
            ),
      ),
    remove: (name) =>
      Effect.suspend(() =>
        step(`remove ${name}`)
          ? Effect.fail(storeFailed(end()))
          : base.remove(name),
      ),
    move: (from, to) =>
      Effect.suspend(() =>
        step(`move ${from}`)
          ? Effect.fail(storeFailed(end()))
          : base.move(from, to),
      ),
  };
  return { folder, steps };
};

const seedCount = (store: Store) =>
  Effect.gen(function* () {
    yield* store.open(fileA, ownerA);
    yield* writeRange(store, fileA, 0);
    yield* writeRange(store, fileA, 16);
    yield* store.close(fileA);
    yield* TestClock.adjust("1 second");
    yield* store.open(fileB, ownerB);
    yield* writeRange(store, fileB, 0);
    yield* writeRange(store, fileB, 16);
    yield* writeRange(store, fileB, 32);
    yield* store.close(fileB);
    yield* store.usage([]);
  });

const sessionAfterStart = (store: Store) =>
  Effect.gen(function* () {
    yield* TestClock.adjust("1 second");
    yield* store.open(fileC, ownerC);
    yield* writeRange(store, fileC, 0);
    yield* writeRange(store, fileC, 16);
    yield* store.close(fileC);
    yield* TestClock.adjust("1 second");
    yield* store.open(fileA, ownerA);
    yield* writeRange(store, fileA, 32);
    yield* store.close(fileA);
    yield* store.evict(
      { kind: "fit", limit: 60 },
      { keptItems: [ownerA.itemKey], open: [] },
    );
    yield* TestClock.adjust("1 second");
    yield* store.open(fileD, ownerC);
    yield* writeRange(store, fileD, 48);
    yield* store.close(fileD);
    yield* store.usage([ownerA.itemKey]);
  });

describe("the count of the file store", () => {
  it.effect(
    "counts 300 stored files after a start from its index, and reads again only the file opened since",
    () =>
      Effect.gen(function* () {
        const FILES = 300;
        const folder = memoryStoreFolder();
        yield* inStore(folder, (store) =>
          Effect.gen(function* () {
            for (let i = 0; i < FILES; i++) {
              const { file, owner } = manyFile(i);
              yield* store.open(file, owner);
              yield* writeRange(store, file, 0);
              yield* store.close(file);
            }
            yield* store.usage([]);
          }),
        );
        const settings = openings(folder);
        const atStart = yield* inStore(settings.folder, (store) =>
          store.usage([]),
        );
        const afterOpen = openings(folder);
        const first = manyFile(0);
        const eviction = yield* inStore(afterOpen.folder, (store) =>
          Effect.gen(function* () {
            yield* store.open(first.file, first.owner);
            afterOpen.opened.length = 0;
            return yield* store.evict(
              { kind: "fit", limit: FILES * 16 },
              NOTHING_KEPT,
            );
          }),
        );
        const { truth } = yield* countBesideTruth(folder, folder, {
          keptItems: [],
          limit: FILES * 16,
        });
        expect({
          atStart,
          settingsOpened: settings.opened.toSorted(),
          eviction,
          evictionOpened: afterOpen.opened.filter(
            (name) =>
              !name.startsWith(first.file.md5) && !COUNT_ENTRIES.includes(name),
          ),
        }).toEqual({
          atStart: truth.usage,
          settingsOpened: COUNT_ENTRIES,
          eviction: truth.eviction,
          evictionOpened: [],
        });
      }),
  );

  it.effect(
    "answers as a count of every file does after a Worker that ends at any step of a session",
    () =>
      Effect.gen(function* () {
        const dryFolder = memoryStoreFolder();
        yield* inStore(dryFolder, seedCount);
        const { folder: dry, steps } = endingAtStep(dryFolder, null);
        yield* inStore(dry, sessionAfterStart);
        const rows = yield* Effect.forEach(
          steps.map((step, at) => [step, at] as const),
          ([step, at]) =>
            Effect.gen(function* () {
              const folder = memoryStoreFolder();
              yield* inStore(folder, seedCount);
              const ending = endingAtStep(folder, at);
              yield* Effect.exit(inStore(ending.folder, sessionAfterStart));
              const { counted, truth } = yield* countBesideTruth(
                folder,
                folder,
                { keptItems: [ownerA.itemKey], limit: 20 },
              );
              return { at, step, counted, truth };
            }),
          { concurrency: 1 },
        );
        expect(steps.length).toBeGreaterThan(40);
        expect(steps).toEqual(
          expect.arrayContaining([
            "create journal",
            "write journal",
            "write index",
            "truncate index",
            "truncate journal",
          ]),
        );
        expect(
          rows.map(({ at, step, counted }) => ({ at, step, ...counted })),
        ).toEqual(rows.map(({ at, step, truth }) => ({ at, step, ...truth })));
      }),
  );

  it.effect(
    "counts every file again when its index is torn or a byte of it changed",
    () =>
      Effect.gen(function* () {
        const damages = {
          torn: (folder: MemoryStoreFolder) => folder.tear("index", 3),
          changed: (folder: MemoryStoreFolder) => {
            const bytes = folder.contents("index")!;
            const at = new TextDecoder().decode(bytes).indexOf(",48,") + 1;
            bytes[at] = "5".charCodeAt(0);
            folder.tear("index", bytes.byteLength);
            return Effect.flatMap(folder.open("index", "existing"), (opened) =>
              Effect.sync(() => {
                const file = Option.getOrThrow(opened);
                file.write(bytes, { at: 0 });
                file.close();
              }),
            );
          },
        };
        for (const [damage, apply] of Object.entries(damages)) {
          const folder = memoryStoreFolder();
          yield* inStore(folder, seedCount);
          const applied = apply(folder);
          if (Effect.isEffect(applied)) yield* applied;
          const counting = openings(folder);
          const { counted, truth } = yield* countBesideTruth(
            counting.folder,
            folder,
            { keptItems: [], limit: 20 },
          );
          expect({ damage, ...counted }).toEqual({ damage, ...truth });
          expect(counting.opened).toEqual(
            expect.arrayContaining([`${fileA.md5}.head`, `${fileB.md5}.head`]),
          );
        }
      }),
  );

  it.effect(
    "counts every file again when the folder holds a name that neither its index nor its journal names",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, seedCount);
        const record = yield* Effect.flatMap(
          folder.open(`${ownerC.attachmentKey}.owner`, "create"),
          (opened) => Effect.fromOption(opened),
        );
        record.write(
          encodeOwner({
            md5: fileB.md5,
            itemKey: OWNER_C_ITEM,
            name: ownerC.name,
            newerInPart: null,
          }),
          { at: 0 },
        );
        record.close();
        const counted = yield* countOf(folder, {
          keptItems: [ownerC.itemKey],
          limit: 1000,
        });
        expect(counted.usage).toEqual({ kept: 48, notKept: 32 });
      }),
  );

  it.effect(
    "keeps a file whose owner record names a kept item now, though its index names another",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        yield* inStore(folder, seedCount);
        const record = yield* Effect.flatMap(
          folder.open(OWNER_A, "existing"),
          (opened) => Effect.fromOption(opened),
        );
        const moved = encodeOwner({
          md5: fileA.md5,
          itemKey: KEPT_ITEM,
          name: ownerA.name,
          newerInPart: null,
        });
        record.write(moved, { at: 0 });
        record.truncate(moved.byteLength);
        record.close();
        const eviction = yield* inStore(folder, (store) =>
          store.evict({ kind: "clear" }, { keptItems: [KEPT_ITEM], open: [] }),
        );
        expect(eviction.files).toBe(1);
        expect(folder.contents(fileA.md5)).toBeDefined();
        expect(folder.contents(fileB.md5)).toBeUndefined();
      }),
  );
});
