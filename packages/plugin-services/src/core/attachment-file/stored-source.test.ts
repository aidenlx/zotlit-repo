import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import type {
  FileIdentity,
  RangedSource,
} from "#worker/attachment-file/source.ts";
import type { AttachmentStore } from "#worker/attachment-file/store.ts";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import { createHash } from "node:crypto";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import { fillFile, storedPresence } from "./keep.ts";
import { storeBackedSource, watchFile } from "./stored-source.ts";
import { connectAttachmentStore } from "./worker-host.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import { entryName } from "#worker/attachment-file/layout.ts";
import { Md5, SourceReadFailed } from "#worker/attachment-file/source.ts";
import { presenceOf, StoreFailed } from "#worker/attachment-file/store.ts";
import { reportFailure } from "#worker/attachment-file/verification.ts";

type Store = AttachmentStore["Service"];

const SIZE = 256;
const owner = { attachmentKey: "ABCD2345", itemKey: "WXYZ6789", name: "A.pdf" };
const OTHER_MD5 = Schema.decodeSync(Md5)("b".repeat(32));
const BYTES = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7 + 3) & 255);
const file = {
  md5: Schema.decodeSync(Md5)(createHash("md5").update(BYTES).digest("hex")),
  size: SIZE,
};

interface Network {
  readonly reads: (readonly [number, number])[];
  connects: number;
  bytes: Uint8Array;
  failWith: SourceReadFailed["reason"] | null;
  gate: Deferred.Deferred<void> | null;
  readonly source: Effect.Effect<RangedSource, SourceReadFailed>;
}

function network(identity: FileIdentity = file): Network {
  const state: Network = {
    reads: [],
    connects: 0,
    bytes: BYTES,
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
            return state.bytes.slice(offset, offset + length);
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
    "closes only views of the mismatched file across windows even when the worker fails",
    () =>
      Effect.gen(function* () {
        const worker = Effect.fail(
          StoreFailed.make({ message: "Store unavailable" }),
        );
        const first = yield* connectAttachmentStore(worker, ["vault", "files"]);
        const second = yield* connectAttachmentStore(worker, [
          "vault",
          "files",
        ]);
        const closed: string[] = [];
        const received = Promise.withResolvers<void>();
        watchFile(first, file)(() => closed.push("local"));
        watchFile(second, { ...file, md5: OTHER_MD5 })(() =>
          closed.push("other"),
        );
        watchFile(
          second,
          file,
        )(() => {
          closed.push("remote");
          received.resolve();
        });
        yield* reportFailure(
          first,
          file,
        )(
          SourceReadFailed.make({
            reason: "changed",
            mismatch: "digest",
            message: "wrong digest",
          }),
        );
        yield* Effect.promise(() => received.promise);
        expect(closed).toEqual(["local", "remote"]);
      }),
  );

  it.effect(
    "hashes overlapping ranges once even if pdf.js takes their buffers",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const source = yield* sourceOver(store, network());
        for (const offset of [192, 32, 0, 144, 96]) {
          const part = yield* source.read(offset, 64);
          expect(part).toEqual(BYTES.slice(offset, offset + 64));
          part.fill(0);
        }
        const stored = yield* store.open(file, owner);
        expect(stored).toEqual([]);
      }),
  );

  it.effect.each([
    "network",
    "range end",
    "Keep",
    "disk",
    "staged write",
    "staged commit",
  ] as const)(
    "notifies both previews of a %s mismatch and lets a fresh read and Keep succeed",
    (mode) =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const store = yield* storeIn(folder);
        const net = network();
        const bad = BYTES.slice().fill(177, 0, 64);
        if (mode === "disk") {
          yield* storedPresence(store, file, owner);
          yield* write(store, 0, SIZE);
        } else net.bytes = bad;
        const preview = Effect.flatMap(
          storedPresence(store, file, owner),
          (presence) =>
            storeBackedSource({ store, file, presence, network: net.source }),
        );
        const source = yield* preview;
        const second = yield* preview;
        const closed: string[] = [];
        source.onInvalidated?.(() => closed.push("first"));
        second.onInvalidated?.(() => closed.push("second"));
        watchFile(store, { ...file, md5: OTHER_MD5 })(() =>
          closed.push("other"),
        );
        const keep = Effect.gen(function* () {
          const presence = yield* storedPresence(store, file, owner);
          yield* fillFile(
            { store, file, presence, owner, network: net.source },
            () => Effect.void,
            { rangeBytes: 32, concurrentRanges: 2 },
          );
        });
        switch (mode) {
          case "disk": {
            const name = entryName({ kind: "data", md5: file.md5 });
            const opened = yield* folder.open(name, "existing");
            const data = Option.getOrThrow(opened);
            data.write(bad, { at: 0 });
            data.flush();
            data.close();
            for (const view of [source, second]) {
              const shown = yield* view.read(0, 8);
              expect(shown).toEqual(BYTES.slice(0, 8));
            }
            yield* keep;
            break;
          }
          case "staged write":
            yield* Effect.flip(store.write(file, 0, bad));
            break;
          case "staged commit": {
            const id = yield* store.begin(file, owner);
            yield* store.stage(id, 0, bad);
            yield* Effect.flip(store.commit(id));
            yield* store.discard(id);
            break;
          }
          case "range end": {
            yield* source.read(160, 96);
            const first = yield* source.read(0, 128);
            first.fill(0);
            const failure = yield* Effect.flip(source.read(96, 96));
            expect(failure).toMatchObject({ reason: "changed" });
            break;
          }
          case "Keep":
          case "network": {
            const failure = yield* Effect.flip(
              mode === "Keep" ? keep : source.read(0, SIZE),
            );
            expect(failure).toMatchObject({ reason: "changed" });
            break;
          }
        }
        expect(closed).toEqual(["first", "second"]);
        const left = yield* storedPresence(store, file, owner);
        expect(left).toEqual(mode === "disk" ? [{ start: 0, end: SIZE }] : []);
        net.bytes = BYTES;
        if (mode === "Keep") yield* keep;
        const retry = yield* source.read(0, SIZE);
        expect(retry).toEqual(BYTES);
        yield* keep;
        const stored = yield* store.read(file, 0, SIZE);
        expect(stored).toEqual(Option.some(BYTES));
      }),
  );

  it.effect(
    "never publishes or stores a network part of the wrong length",
    () =>
      Effect.gen(function* () {
        for (const length of [0, 15, 17]) {
          const store = yield* storeIn(memoryStoreFolder());
          const net = network();
          const source = yield* sourceOver(store, {
            ...net,
            source: Effect.map(net.source, (remote) => ({
              ...remote,
              read: () => Effect.succeed(BYTES.slice(8, 8 + length)),
            })),
          });
          const result = yield* Effect.exit(source.read(8, 16));
          yield* source.idle;
          const kept = yield* store.read(file, 8, 1);
          expect(kept).toEqual(Option.none());
          expect(Exit.isFailure(result)).toBe(true);
        }
      }),
  );

  it.effect(
    "keeps a whole verified read, but never the gaps fetched for a view",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const net = network();
        const source = yield* sourceOver(store, net);

        const first = yield* source.read(32, 192);
        const asked = [...net.reads];
        const again = yield* source.read(0, SIZE);
        yield* source.idle;
        const whole = yield* store.read(file, 0, SIZE);
        const cached = yield* source.read(64, 64);
        expect(cached).toEqual(BYTES.slice(64, 128));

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
          after: 2,
          stored: true,
        });
        expect(net.reads.at(-1)).toEqual([0, SIZE]);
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
      yield* write(store, 0, SIZE);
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
    "rejects a complete read with a repeated prefix before publication",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const net = network();
        const source = yield* sourceOver(store, {
          ...net,
          source: Effect.map(net.source, (remote) => ({
            ...remote,
            read: () =>
              Effect.succeed(
                Uint8Array.from([
                  ...BYTES.slice(0, 128),
                  ...BYTES.slice(0, 128),
                ]),
              ),
          })),
        });
        const reason = yield* reasonOf(source.read(0, SIZE));
        const present = yield* store.open(file, owner);
        expect({ reason, present }).toEqual({ reason: "changed", present: [] });
      }),
  );

  it.effect("serves a page without writing a single unverified byte", () =>
    Effect.gen(function* () {
      const store = yield* storeIn(memoryStoreFolder());
      const net = network();
      const source = yield* sourceOver(store, net);
      const page = yield* source.read(0, 64);
      expect(page).toEqual(BYTES.slice(0, 64));
      yield* source.idle;
      const preview = yield* store.read(file, 0, 1);
      expect(preview).toEqual(Option.none());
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

        const first = yield* source.read(0, SIZE);
        yield* source.idle;
        const second = yield* source.read(0, SIZE);

        expect({ first: first, second: second, reads: net.reads }).toEqual({
          first: BYTES.slice(0, SIZE),
          second: BYTES.slice(0, SIZE),
          reads: [
            [0, SIZE],
            [0, SIZE],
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

  it.effect.each([
    "correct",
    "substituted prefix",
    "substituted tail",
  ] as const)(
    "checks all delivered bytes after reconnecting for one range (%s)",
    (reply) =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        const net = network();
        const source = yield* sourceOver(store, net);
        let closed = 0;
        source.onInvalidated(() => closed++);
        watchFile(store, file)(() => closed++);
        if (reply === "substituted prefix") net.bytes = BYTES.slice().fill(177);
        yield* source.read(0, 64);
        net.failWith = "offline";
        yield* Effect.flip(source.read(192, 64));
        expect(closed).toBe(0);
        net.failWith = null;
        net.bytes =
          reply === "substituted tail" ? BYTES.slice().fill(177) : BYTES;
        yield* source.read(192, 64);
        expect(net.connects).toBe(2);
        net.bytes = BYTES;
        const last = source.read(64, 128);
        if (reply === "correct") {
          const bytes = yield* last;
          expect(bytes).toEqual(BYTES.slice(64, 192));
          expect(closed).toBe(0);
        } else {
          const failure = yield* Effect.flip(last);
          expect(failure.mismatch).toBe("digest");
          expect(closed).toBe(2);
        }
        const stored = yield* store.read(file, 0, SIZE);
        expect(stored).toEqual(Option.none());
      }),
  );

  it.effect(
    "fails a read of a missing range with the reason of the network, including a prefix that was never verified",
    () =>
      Effect.gen(function* () {
        const store = yield* storeIn(memoryStoreFolder());
        yield* Effect.flip(write(store, 0, 64));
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
          yield* Effect.flip(write(store, 0, 64));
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
    "keeps the owner but no unverified bytes when the file is gone from the network or the plan ended",
    () =>
      Effect.gen(function* () {
        for (const reason of ["gone", "refused"] as const) {
          const store = yield* storeIn(memoryStoreFolder());
          yield* Effect.flip(write(store, 0, 64));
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
