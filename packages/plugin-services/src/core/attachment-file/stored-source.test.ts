import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import type {
  FileIdentity,
  RangedSource,
} from "#worker/attachment-file/source.ts";
import type { AttachmentStore } from "#worker/attachment-file/store.ts";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option, Schema } from "effect";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import { storeBackedSource } from "./stored-source.ts";

import { fileFor } from "#__fixtures__/attachment-file.ts";
import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import { Md5, SourceReadFailed } from "#worker/attachment-file/source.ts";
import { presenceOf, StoreFailed } from "#worker/attachment-file/store.ts";

type Store = AttachmentStore["Service"];

const SIZE = 256;
const owner = { attachmentKey: "ABCD2345", itemKey: "WXYZ6789", name: "A.pdf" };
const OTHER_MD5 = Schema.decodeSync(Md5)("b".repeat(32));
const BYTES = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7 + 3) & 255);
const file = fileFor(BYTES);

interface Network {
  readonly reads: (readonly [number, number])[];
  connects: number;
  failWith: SourceReadFailed["reason"] | null;
  gate: Deferred.Deferred<void> | null;
  readonly source: Effect.Effect<RangedSource, SourceReadFailed>;
}

function network(identity: FileIdentity = file): Network {
  const state: Network = {
    reads: [],
    connects: 0,
    failWith: null,
    gate: null,
    source: Effect.sync(() => {
      state.connects++;
      return {
        kind: "ranged",
        ...identity,
        read: (offset, length) =>
          Effect.gen(function* () {
            state.reads.push([offset, offset + length]);
            if (state.gate) yield* Deferred.await(state.gate);
            if (state.failWith)
              return yield* SourceReadFailed.make({
                reason: state.failWith,
                message: "the stand-in refused",
              });
            return BYTES.slice(offset, offset + length);
          }),
      };
    }),
  };
  return state;
}

const storeIn = (folder: MemoryStoreFolder) => makeFileStore(folder);

const sourceOver = (store: Store, net: Network) =>
  Effect.gen(function* () {
    const presence = yield* store.open(file, owner);
    return yield* storeBackedSource({
      store,
      file,
      presence,
      network: net.source,
    });
  });

const write = (store: Store, start: number, end: number) =>
  store.write(file, start, BYTES.slice(start, end));

const reasonOf = <A>(read: Effect.Effect<A, SourceReadFailed>) =>
  Effect.map(Effect.flip(read), ({ reason }) => reason);

describe("a source that reads through the attachment store", () => {
  it.effect(
    "rejects a wrong byte count before returning or storing a range",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        for (const length of [7, 9]) {
          const source = yield* storeBackedSource({
            store,
            file,
            presence: presenceOf([]),
            network: Effect.succeed({
              ...file,
              kind: "ranged",
              read: () => Effect.succeed(BYTES.slice(0, length)),
            }),
          });
          const failure = yield* reasonOf(source.read(0, 8));
          expect(failure).toBe("failed");
          yield* source.idle;
          const usage = yield* store.usage;
          expect(usage).toEqual({ kept: 0, notKept: 0 });
        }
      }),
  );

  it.effect(
    "never reuses a partial file or a complete file with the wrong digest",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* store.open(file, owner);
        yield* store.write(file, 0, new Uint8Array(32));
        const partial = yield* store.read(file, 0, 32);
        expect(partial).toEqual(Option.none());
        yield* Effect.ignore(store.write(file, 32, new Uint8Array(SIZE - 32)));
        const presence = yield* store.open(file, owner);
        expect(presence).toEqual([]);
        const whole = yield* store.read(file, 0, SIZE);
        expect(whole).toEqual(Option.none());
      }),
  );

  it.effect(
    "fetches ranges over unverified bytes and publishes the complete file",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 0, 64);
        yield* write(store, 128, 192);
        const net = network();
        const source = yield* sourceOver(store, net);

        const first = yield* source.read(32, 192);
        const asked = [...net.reads];
        const again = yield* source.read(0, SIZE);
        yield* source.idle;
        const whole = yield* store.read(file, 0, SIZE);

        expect({
          first: first,
          asked,
          again: again,
          after: net.reads.length,
          stored: Option.isSome(whole),
        }).toEqual({
          first: BYTES.slice(32, 224),
          asked: [[32, 224]],
          again: BYTES,
          after: 3,
          stored: true,
        });
        expect(net.reads.at(-1)).toEqual([224, 256]);
      }),
  );

  it.effect(
    "opens a file that the store holds whole with no network at all",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 0, SIZE);
        const net = network();
        const source = yield* sourceOver(store, net);

        const bytes = yield* source.read(10, 200);

        expect({ bytes: bytes, connects: net.connects }).toEqual({
          bytes: BYTES.slice(10, 210),
          connects: 0,
        });
      }),
  );

  it.effect(
    "sends one request for a part that two reads ask for while it is in flight",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const net = network();
        net.gate = yield* Deferred.make<void>();
        const source = yield* sourceOver(store, net);

        const one = yield* Effect.forkChild(source.read(0, 64));
        yield* Effect.yieldNow;
        const two = yield* Effect.forkChild(source.read(0, 64));
        const wider = yield* Effect.forkChild(source.read(32, 96));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(net.gate, undefined);
        const results = yield* Fiber.joinAll([one, two, wider]);

        expect({ reads: net.reads, results }).toEqual({
          reads: [
            [0, 64],
            [64, 128],
          ],
          results: [
            BYTES.slice(0, 64),
            BYTES.slice(0, 64),
            BYTES.slice(32, 128),
          ],
        });
      }),
  );

  it.effect("returns a new buffer for each read", () =>
    Effect.gen(function* () {
      const store = yield* storeIn(memoryStoreFolder());
      yield* write(store, 0, 64);
      const source = yield* sourceOver(store, network());

      const [stored, again, fetched, refetched] = yield* Effect.all(
        [
          source.read(0, 64),
          source.read(0, 64),
          source.read(64, 64),
          source.read(64, 64),
        ],
        { concurrency: 1 },
      );

      expect(stored.buffer).not.toBe(again.buffer);
      expect(fetched.buffer).not.toBe(refetched.buffer);
    }),
  );

  it.effect(
    "hands the fetched bytes to a page read while the store is held, and keeps them once the store goes on",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 64, SIZE);
        const gate = yield* Deferred.make<void>();
        const held: Store = {
          ...store,
          write: (target, offset, bytes) =>
            Deferred.await(gate).pipe(
              Effect.andThen(store.write(target, offset, bytes)),
            ),
        };
        const net = network();
        const source = yield* sourceOver(held, net);

        const bytes = yield* source.read(0, 64);
        const before = yield* store.read(file, 0, 64);
        yield* Deferred.succeed(gate, undefined);
        yield* source.idle;
        const after = yield* store.read(file, 0, 64);

        expect({
          bytes,
          before: Option.isSome(before),
          after: Option.getOrNull(after),
        }).toEqual({
          bytes: BYTES.slice(0, 64),
          before: false,
          after: BYTES.slice(0, 64),
        });
      }),
  );

  it.effect(
    "hands the fetched bytes to the read when the store fails to keep them, and asks again next time",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const failing: Store = {
          ...store,
          write: () => Effect.fail(StoreFailed.make({ message: "full" })),
        };
        const net = network();
        const source = yield* sourceOver(failing, net);

        const first = yield* source.read(0, 64);
        yield* source.idle;
        const second = yield* source.read(0, 64);

        expect({ first: first, second: second, reads: net.reads }).toEqual({
          first: BYTES.slice(0, 64),
          second: BYTES.slice(0, 64),
          reads: [
            [0, 64],
            [0, 64],
          ],
        });
      }),
  );

  it.effect(
    "reads a range from the network when the store fails to read it or lost it",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 0, SIZE);
        const net = network();
        const failingRead: Store = {
          ...store,
          read: () => Effect.fail(StoreFailed.make({ message: "dead" })),
        };
        const unreadable = yield* sourceOver(failingRead, net);
        const throughFailure = yield* unreadable.read(0, 64);
        const cleared = yield* storeBackedSource({
          store: yield* storeIn(memoryStoreFolder()),
          file,
          presence: presenceOf([{ start: 0, end: SIZE }]),
          network: net.source,
        });
        const afterClear = yield* cleared.read(64, 64);
        yield* cleared.idle;
        const refilled = yield* cleared.read(64, 64);

        expect({
          throughFailure: throughFailure,
          afterClear: afterClear,
          refilled: refilled,
          reads: net.reads,
        }).toEqual({
          throughFailure: BYTES.slice(0, 64),
          afterClear: BYTES.slice(64, 128),
          refilled: BYTES.slice(64, 128),
          reads: [
            [0, 64],
            [64, 128],
            [64, 128],
          ],
        });
      }),
  );

  it.effect(
    "logs its first read from start to end, its first range from the store, and each range that the store fails to read or lost",
    () =>
      Effect.gen(function* () {
        using logs = captureLogRecords();
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 0, SIZE);
        const source = yield* sourceOver(store, network());
        yield* source.read(0, 128);
        yield* source.read(0, 64);
        const failingRead: Store = {
          ...store,
          read: () => Effect.fail(StoreFailed.make({ message: "dead" })),
        };
        const failing = yield* sourceOver(failingRead, network());
        yield* failing.read(0, 64);
        const cleared = yield* storeBackedSource({
          store: yield* storeIn(memoryStoreFolder()),
          file,
          presence: presenceOf([{ start: 0, end: SIZE }]),
          network: network().source,
        });
        yield* cleared.read(64, 64);

        expect(
          logs.records.map(({ rawMessage, level, properties }) => [
            level,
            rawMessage,
            properties["begin"],
            properties["end"],
            properties["store"] ?? null,
            properties["network"] ?? null,
            typeof properties["ms"],
          ]),
        ).toEqual([
          [
            "debug",
            "readRange of a store-backed source started its first read",
            0,
            128,
            1,
            0,
            "number",
          ],
          [
            "debug",
            "fromStore gave its first range from the store",
            0,
            128,
            null,
            null,
            "number",
          ],
          [
            "debug",
            "readRange of a store-backed source ended its first read",
            0,
            128,
            null,
            null,
            "number",
          ],
          [
            "debug",
            "readRange of a store-backed source started its first read",
            0,
            64,
            1,
            0,
            "number",
          ],
          [
            "warning",
            "fromStore could not read a range, so the network reads it",
            0,
            64,
            null,
            null,
            "number",
          ],
          [
            "debug",
            "readRange of a store-backed source ended its first read",
            0,
            64,
            null,
            null,
            "number",
          ],
          [
            "debug",
            "readRange of a store-backed source started its first read",
            64,
            128,
            1,
            0,
            "number",
          ],
          [
            "debug",
            "fromStore found no range where the presence map had one, so readRange plans it again",
            64,
            128,
            null,
            null,
            "number",
          ],
          [
            "debug",
            "readRange of a store-backed source ended its first read",
            64,
            128,
            null,
            null,
            "number",
          ],
        ]);
      }),
  );

  it.effect(
    "fails offline even for ranges that have already reached the store",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* write(store, 0, 64);
        const net = network();
        net.failWith = "offline";
        const source = yield* sourceOver(store, net);

        const missing = yield* reasonOf(source.read(64, 64));
        const spanning = yield* reasonOf(source.read(0, 128));
        const present = yield* reasonOf(source.read(0, 64));
        net.failWith = null;
        const online = yield* source.read(64, 64);

        expect({
          missing,
          spanning,
          present: present,
          online: online,
        }).toEqual({
          missing: "offline",
          spanning: "offline",
          present: "offline",
          online: BYTES.slice(64, 128),
        });
      }),
  );

  it.effect(
    "drops the stored bytes when the network holds another file, at its first answer or later",
    () =>
      Effect.gen(function* () {
        for (const late of [false, true]) {
          const store = yield* storeIn(memoryStoreFolder());
          yield* write(store, 0, 64);
          const net = late ? network() : network({ ...file, md5: OTHER_MD5 });
          if (late) net.failWith = "changed";
          const source = yield* sourceOver(store, net);

          const reason = yield* reasonOf(source.read(0, 128));
          const found = yield* store.find(owner.attachmentKey);
          const stored = yield* store.read(file, 0, 64);

          expect({ late, reason, found: Option.isSome(found), stored }).toEqual(
            {
              late,
              reason: "changed",
              found: false,
              stored: Option.none(),
            },
          );
        }
      }),
  );

  it.effect(
    "keeps the stored bytes when the file is gone from the network or the plan ended",
    () =>
      Effect.gen(function* () {
        for (const reason of ["gone", "refused"] as const) {
          const store = yield* storeIn(memoryStoreFolder());
          yield* write(store, 0, 64);
          const net = network();
          net.failWith = reason;
          const source = yield* sourceOver(store, net);

          const failed = yield* reasonOf(source.read(0, 128));
          const found = yield* store.find(owner.attachmentKey);
          const stored = yield* store.read(file, 0, 64);

          expect({
            failed,
            found: Option.isSome(found),
            stored: Option.isSome(stored),
          }).toEqual({ failed: reason, found: true, stored: false });
        }
      }),
  );
});
