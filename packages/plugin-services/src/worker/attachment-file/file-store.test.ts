import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import { makeFileStore } from "./file-store.ts";
import type { FileIdentity } from "./source.ts";
import { Md5 } from "./source.ts";
import type { AttachmentStore, StoreFailed } from "./store.ts";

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
  folder: MemoryStoreFolder,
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

const failure = <A>(effect: Effect.Effect<A, StoreFailed>) =>
  Effect.map(Effect.flip(effect), (error) => error._tag);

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
                store.usage,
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
            yield* writeWhole(store, fileD);
            for (const [file, owner] of [
              [fileB, ownerB],
              [fileA, ownerA],
              [fileC, ownerC],
            ] as const) {
              yield* TestClock.adjust("1 second");
              yield* store.open(file, owner);
              yield* writeWhole(store, file);
            }
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerB);
            yield* store.evict(3 * SIZE);
            const first = yield* Effect.all(
              [store.read(fileD, 0, SIZE), store.read(fileA, 0, SIZE)],
              { concurrency: 1 },
            );
            yield* store.evict(2 * SIZE);
            const second = yield* Effect.all(
              [
                store.read(fileA, 0, SIZE),
                store.find(ownerA.attachmentKey),
                store.read(fileB, 0, SIZE),
                store.usage,
              ],
              { concurrency: 1 },
            );
            return [first, second] as const;
          }),
        );
        expect(afterFirst).toEqual([
          Option.none(),
          Option.some(bytesOf(fileA)),
        ]);
        expect(afterSecond).toEqual([
          Option.none(),
          Option.none(),
          Option.some(bytesOf(fileB)),
          { kept: 0, notKept: 2 * SIZE },
        ]);
        expect(folder.removals).toEqual([
          `${fileD.md5}.ranges`,
          fileD.md5,
          `${fileA.md5}.ranges`,
          fileA.md5,
          `${fileA.md5}.head`,
          `${ownerA.attachmentKey}.owner`,
        ]);
      }),
  );

  it.effect("never evicts or counts a kept file as not kept", () =>
    Effect.gen(function* () {
      const [kept, evicted, read, released] = yield* inStore(
        memoryStoreFolder(),
        (store) =>
          Effect.gen(function* () {
            yield* store.open(fileA, ownerA);
            yield* writeRange(store, fileA, 0);
            yield* TestClock.adjust("1 second");
            yield* store.open(fileB, ownerB);
            yield* writeWhole(store, fileB);
            yield* store.keep(ownerA.itemKey, true);
            const usage = yield* store.usage;
            yield* store.evict(0);
            const after = yield* Effect.all(
              [store.usage, store.read(fileA, 0, 16)],
              { concurrency: 1 },
            );
            yield* store.keep(ownerA.itemKey, false);
            yield* store.keep(ownerA.itemKey, false);
            return [usage, ...after, yield* store.usage] as const;
          }),
      );
      expect(kept).toEqual({ kept: 16, notKept: SIZE });
      expect(evicted).toEqual({ kept: 16, notKept: 0 });
      expect(read).toEqual(Option.some(range(fileA, 0, 16)));
      expect(released).toEqual({ kept: 0, notKept: 16 });
    }),
  );

  it.effect("refuses a key that is not a Zotero key", () =>
    Effect.gen(function* () {
      const failures = yield* inStore(memoryStoreFolder(), (store) =>
        Effect.all(
          [
            failure(store.find("../ABCD2345")),
            failure(store.open(fileA, { ...ownerA, itemKey: "x" })),
            failure(store.keep("a.kept", true)),
          ],
          { concurrency: 1 },
        ),
      );
      expect(failures).toEqual(Array(3).fill("StoreFailed"));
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

  it.effect("fails with the name of the error the file system threw", () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      const error = yield* inStore(folder, (first) =>
        Effect.andThen(
          writeRange(first, fileA, 0),
          Effect.flip(inStore(folder, (second) => second.read(fileA, 0, 16))),
        ),
      );
      expect(error._tag).toBe("StoreFailed");
      expect(error.message).toMatch(/^NoModificationAllowedError: /u);
      expect(error.errorName).toBe("NoModificationAllowedError");
    }),
  );
});
