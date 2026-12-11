import type {
  RangedSource,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import type {
  AttachmentStore,
  PresenceMap,
} from "#worker/attachment-file/store.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Schema,
} from "effect";
import { createHash, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";

import type { DavStandOptions } from "./__fixtures__/webdav-stand.ts";
import { davStand, propXml } from "./__fixtures__/webdav-stand.ts";
import type { ZipEntryInput } from "./__fixtures__/zip.ts";
import { zipOf } from "./__fixtures__/zip.ts";
import type { DownloadEvent, FileDownload, KeepOptions } from "./keep.ts";
import {
  fillFile,
  itemKeep,
  keptItemsOf,
  QUEUED,
  rangesToKeep,
  stepDownload,
  wholeKeptItemsOf,
  writeWholeFile,
} from "./keep.ts";
import type { WebDavRoot } from "./webdav.ts";
import { makeWebDav } from "./webdav.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import { Md5, SourceReadFailed } from "#worker/attachment-file/source.ts";
import { presenceOf, StoreFailed } from "#worker/attachment-file/store.ts";

type Store = AttachmentStore["Service"];

const SIZE = 256;
const file = { md5: Schema.decodeSync(Md5)("c".repeat(32)), size: SIZE };
const owner = { attachmentKey: "ABCD2345", itemKey: "WXYZ6789", name: "A.pdf" };
const BYTES = Uint8Array.from({ length: SIZE }, (_, i) => (i * 5 + 1) & 255);
const SMALL: KeepOptions = { rangeBytes: 32, concurrentRanges: 2 };

const presence = (...ranges: (readonly [number, number])[]): PresenceMap =>
  presenceOf(ranges.map(([start, end]) => ({ start, end })));

describe("the kept set", () => {
  it("reads each Indexed Key that a device key holds, and leaves out an entry that is not one", () => {
    expect([
      keptItemsOf(["ABCD2345", "WXYZ6789g17"]),
      keptItemsOf(null),
      keptItemsOf("ABCD2345"),
      keptItemsOf(["ABCD2345", "not a key"]),
    ]).toEqual([
      new Set(["ABCD2345", "WXYZ6789g17"]),
      new Set(),
      new Set(),
      new Set(["ABCD2345"]),
    ]);
  });

  it("gives eviction the item keys of the kept set, and none when the device key holds a value that does not decode as a whole", () => {
    expect([
      wholeKeptItemsOf(["ABCD2345", "WXYZ6789g17"]),
      wholeKeptItemsOf(null),
      wholeKeptItemsOf([]),
      wholeKeptItemsOf("ABCD2345"),
      wholeKeptItemsOf(["ABCD2345", "not a key"]),
      wholeKeptItemsOf({ ABCD2345: true }),
    ]).toEqual([
      Option.some(new Set(["ABCD2345", "WXYZ6789"])),
      Option.some(new Set()),
      Option.some(new Set()),
      Option.none(),
      Option.none(),
      Option.none(),
    ]);
  });
});

describe("a download", () => {
  const run = (events: readonly DownloadEvent[], from: FileDownload = QUEUED) =>
    events.reduce(stepDownload, from);

  it.each<[string, readonly DownloadEvent[], FileDownload]>([
    [
      "runs with the bytes the store already holds",
      [{ kind: "start", done: 64, total: SIZE }],
      { state: "running", done: 64, total: SIZE },
    ],
    [
      "counts each range that lands",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "progress", bytes: 32 },
        { kind: "progress", bytes: 32 },
      ],
      { state: "running", done: 64, total: SIZE },
    ],
    [
      "ends done",
      [{ kind: "start", done: 0, total: SIZE }, { kind: "finish" }],
      { state: "done", total: SIZE },
    ],
    [
      "stops with its reason",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "fail", reason: "offline" },
      ],
      { state: "failed", reason: "offline", total: SIZE },
    ],
    [
      "stops before it starts",
      [{ kind: "fail", reason: "signed-out" }],
      { state: "failed", reason: "signed-out", total: 0 },
    ],
    [
      "is cancelled while it waits",
      [{ kind: "cancel" }],
      { state: "cancelled" },
    ],
    [
      "stays done after a late cancel",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "finish" },
        { kind: "cancel" },
      ],
      { state: "done", total: SIZE },
    ],
    [
      "stays cancelled when a range lands after the cancel",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "cancel" },
        { kind: "progress", bytes: 32 },
        { kind: "finish" },
      ],
      { state: "cancelled" },
    ],
    ["finishes only once it runs", [{ kind: "finish" }], QUEUED],
  ])("%s", (_, events, expected) => {
    expect(run(events)).toEqual(expected);
  });

  it("gives the item the state of its files together", () => {
    const running: FileDownload = { state: "running", done: 10, total: 100 };
    const done: FileDownload = { state: "done", total: 50 };
    const failed: FileDownload = {
      state: "failed",
      reason: "not-in-source",
      total: 0,
    };
    expect([
      itemKeep([done, running]),
      itemKeep([done, running, QUEUED]),
      itemKeep([running, { state: "failed", reason: "offline", total: 20 }]),
      itemKeep([done, failed]),
      itemKeep([failed, { state: "cancelled" }]),
      itemKeep([done, done]),
      itemKeep([]),
    ]).toEqual([
      { state: "running", done: 60, total: 150 },
      { state: "running", done: 0, total: 0 },
      { state: "running", done: 30, total: 120 },
      { state: "failed", reason: "not-in-source" },
      { state: "cancelled" },
      { state: "done", files: 2 },
      { state: "done", files: 0 },
    ]);
  });
});

describe("the ranges a download reads", () => {
  it("are the parts the store lacks, in pieces of at most the range size, in file order", () => {
    expect(rangesToKeep(presence([0, 40], [100, 110]), 200, 32)).toEqual([
      { start: 40, end: 72 },
      { start: 72, end: 100 },
      { start: 110, end: 142 },
      { start: 142, end: 174 },
      { start: 174, end: 200 },
    ]);
    expect(rangesToKeep(presence([0, 200]), 200, 32)).toEqual([]);
  });
});

interface Network {
  readonly reads: (readonly [number, number])[];
  inFlight: number;
  most: number;
  /** Reads from this index on wait for `gate`. */
  holdFrom: number;
  failFrom: number;
  readonly gate: Deferred.Deferred<void>;
  readonly source: RangedSource;
}

const network = Effect.gen(function* () {
  const gate = yield* Deferred.make<void>();
  const state: Network = {
    reads: [],
    inFlight: 0,
    most: 0,
    holdFrom: Number.POSITIVE_INFINITY,
    failFrom: Number.POSITIVE_INFINITY,
    gate,
    source: {
      kind: "ranged",
      ...file,
      read: (offset, length) =>
        Effect.gen(function* () {
          const index = state.reads.push([offset, offset + length]) - 1;
          state.inFlight++;
          state.most = Math.max(state.most, state.inFlight);
          yield* Effect.yieldNow;
          if (index >= state.holdFrom) yield* Deferred.await(gate);
          if (index >= state.failFrom)
            return yield* SourceReadFailed.make({
              reason: "offline",
              message: "the stand-in is offline",
            });
          return BYTES.slice(offset, offset + length);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              state.inFlight--;
            }),
          ),
        ),
    },
  };
  return state;
});

const fill = (store: Store, net: Network, events: DownloadEvent[] = []) =>
  Effect.gen(function* () {
    const present = yield* store.open(file, owner);
    yield* fillFile(
      {
        store,
        file,
        owner,
        presence: present,
        network: Effect.succeed(net.source),
      },
      (event) => Effect.sync(() => void events.push(event)),
      SMALL,
    );
    return events;
  });

const whole = (store: Store) =>
  Effect.map(store.read(file, 0, SIZE), (bytes) =>
    bytes._tag === "Some"
      ? [...bytes.value].every((b, i) => b === BYTES[i])
      : false,
  );

describe("fillFile", () => {
  it.effect(
    "makes the file whole in the store, range by range, and reports each step",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        const net = yield* network;

        const events = yield* fill(store, net);

        expect({
          reads: net.reads.length,
          whole: yield* whole(store),
          start: events[0],
          progress: events.filter(({ kind }) => kind === "progress").length,
          last: events.at(-1),
        }).toEqual({
          reads: SIZE / 32,
          whole: true,
          start: { kind: "start", done: 0, total: SIZE },
          progress: SIZE / 32,
          last: { kind: "finish" },
        });
      }),
  );

  it.effect(
    "reads only what the store lacks, and nothing for a whole file",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        yield* store.open(file, owner);
        yield* store.write(file, 0, BYTES.slice(0, 100));
        const net = yield* network;

        const events = yield* fill(store, net);
        const again = yield* network;
        yield* fill(store, again);

        expect({
          reads: net.reads,
          start: events[0],
          whole: yield* whole(store),
          second: again.reads,
        }).toEqual({
          reads: [
            [100, 132],
            [132, 164],
            [164, 196],
            [196, 228],
            [228, 256],
          ],
          start: { kind: "start", done: 100, total: SIZE },
          whole: true,
          second: [],
        });
      }),
  );

  it.effect(
    "downloads the whole file again after the system cleared the store",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const first = yield* makeFileStore(folder);
        const firstNet = yield* network;
        yield* fill(first, firstNet);
        folder.clear();
        const net = yield* network;

        const reloaded = yield* makeFileStore(folder);
        yield* fill(reloaded, net);

        expect({
          reads: net.reads.length,
          whole: yield* whole(reloaded),
        }).toEqual({
          reads: SIZE / 32,
          whole: true,
        });
      }),
  );

  it.effect("has at most two ranges in flight", () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      const net = yield* network;
      net.holdFrom = 0;

      const running = yield* Effect.forkChild(fill(store, net));
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
      const held = { reads: net.reads.length, inFlight: net.inFlight };
      yield* Deferred.succeed(net.gate, undefined);
      yield* Fiber.join(running);

      expect({ held, most: net.most, reads: net.reads.length }).toEqual({
        held: { reads: 2, inFlight: 2 },
        most: 2,
        reads: SIZE / 32,
      });
    }),
  );

  it.effect(
    "has at most two ranges fetched and not yet in the store while the store is held, and ends when it is released",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        const net = yield* network;
        const gate = yield* Deferred.make<void>();
        let waiting = 0;
        let most = 0;
        const held: Store = {
          ...store,
          write: (target, offset, bytes) =>
            Effect.suspend(() => {
              waiting++;
              most = Math.max(most, waiting);
              return Deferred.await(gate);
            }).pipe(
              Effect.andThen(store.write(target, offset, bytes)),
              Effect.ensuring(Effect.sync(() => void waiting--)),
            ),
        };

        const running = yield* Effect.forkChild(fill(held, net));
        for (let i = 0; i < 200; i++) yield* Effect.yieldNow;
        const stalled = {
          fetched: net.reads.length - net.inFlight,
          waiting,
        };
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(running);

        expect({ stalled, most, whole: yield* whole(store) }).toEqual({
          stalled: { fetched: 2, waiting: 2 },
          most: 2,
          whole: true,
        });
      }),
  );

  it.effect(
    "keeps the ranges that landed before a cancel, and the next fill reads only the rest",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        const net = yield* network;
        net.holdFrom = 4;

        const running = yield* Effect.forkChild(fill(store, net));
        for (let i = 0; i < 40; i++) yield* Effect.yieldNow;
        yield* Fiber.interrupt(running);
        const resumed = yield* network;
        yield* fill(store, resumed);

        expect({ resumed: resumed.reads, whole: yield* whole(store) }).toEqual({
          resumed: [
            [128, 160],
            [160, 192],
            [192, 224],
            [224, 256],
          ],
          whole: true,
        });
      }),
  );

  it.effect("stops with the reason of the network and keeps what landed", () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      const net = yield* network;
      net.failFrom = 2;

      const failure = yield* Effect.flip(fill(store, net));
      const present = yield* store.open(file, owner);

      expect({
        failure: failure._tag === "SourceReadFailed" && failure.reason,
        present,
      }).toEqual({
        failure: "offline",
        present: presence([0, 64]),
      });
    }),
  );

  it.effect(
    "fails as a store failure when the store did not keep a range",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        const failing: Store = {
          ...store,
          write: (target, offset, bytes) =>
            offset === 64
              ? Effect.fail(StoreFailed.make({ message: "full" }))
              : store.write(target, offset, bytes),
        };
        const events: DownloadEvent[] = [];
        const net = yield* network;

        const failure = yield* Effect.flip(fill(failing, net, events));

        expect({
          tag: failure._tag,
          finished: events.some(({ kind }) => kind === "finish"),
        }).toEqual({
          tag: "StoreFailed",
          finished: false,
        });
      }),
  );
});

describe("writeWholeFile", () => {
  const MIB = 1024 * 1024;
  const md5Of = (bytes: Uint8Array) =>
    Schema.decodeSync(Md5)(createHash("md5").update(bytes).digest("hex"));
  const KEY = "WEBDAV23";
  const DAV_OWNER = {
    attachmentKey: KEY,
    itemKey: "WXYZ6789",
    name: "Paper.pdf",
  };
  /** Another file that the store holds whole before each download. */
  const OTHER = file;
  const OTHER_OWNER = owner;

  /** The WebDAV source of a ZIP of `entry`, whose file the library names as `named`. */
  const davFile = Effect.fnUntraced(function* (
    entry: ZipEntryInput,
    named: Uint8Array,
    options: DavStandOptions = {},
  ) {
    const stand = davStand(options);
    stand.files.set(`${KEY}.zip`, zipOf([entry]));
    stand.files.set(`${KEY}.prop`, propXml(md5Of(named)));
    const answer = yield* makeWebDav(
      requestUrlHttpClient(stand.send),
      256 * 1024,
    ).locate(
      {
        root: stand.root as WebDavRoot,
        user: Redacted.make("reader"),
        password: Redacted.make("s3cret pass"),
      },
      {
        key: KEY,
        linkMode: 0,
        file: { md5: md5Of(named), size: null },
        name: "Paper.pdf",
      },
    );
    if (answer.kind !== "file")
      return yield* SourceReadFailed.make({
        reason: "failed",
        message: `unavailable: ${answer.reason.kind}`,
      });
    return answer.source;
  });

  /** Writes `source` into a store that `wrap` may change, and tells what the store holds after. */
  const writtenOf = Effect.fnUntraced(function* (
    source: WholeSource,
    wrap: (store: Store) => Store = (store) => store,
    interruptAfterFirst = false,
  ) {
    const store = yield* makeFileStore(memoryStoreFolder());
    yield* store.open(OTHER, OTHER_OWNER);
    yield* store.write(OTHER, 0, BYTES);
    yield* store.close(OTHER);
    const before = yield* store.usage([]);
    const landed = yield* Deferred.make<void>();
    let written = 0;
    const fiber = yield* Effect.forkChild(
      writeWholeFile(
        { store: wrap(store), source, owner: DAV_OWNER },
        (bytes) =>
          Effect.andThen(
            Effect.sync(() => {
              written += bytes;
            }),
            Deferred.succeed(landed, undefined),
          ),
      ),
    );
    if (interruptAfterFirst) {
      yield* Deferred.await(landed);
      yield* Fiber.interrupt(fiber);
    }
    const exit = yield* Fiber.await(fiber);
    const stored = yield* store.usage([]);
    const found = yield* store.find(DAV_OWNER.attachmentKey);
    return {
      failed: Exit.isFailure(exit),
      wroteFirst: written > 0,
      stored,
      before,
      found: Option.isSome(found),
    };
  });

  it.effect(
    "leaves no byte of the file in the store when its download fails or stops, and the space of the files before it as it was",
    () =>
      Effect.gen(function* () {
        const file = new Uint8Array(randomBytes(6 * MIB));
        const zeros = new Uint8Array(8 * MIB);
        const deflated = deflateRawSync(file);
        const broken = new Uint8Array(
          Math.floor(deflated.length * 0.7) + 4096,
        ).fill(0xff);
        broken.set(deflated.subarray(0, Math.floor(deflated.length * 0.7)));
        const other = new Uint8Array(file);
        other[0] = (other[0] ?? 0) ^ 0xff;
        const plain = { bytes: file };
        const full = (inner: Store): Store => {
          let writes = 0;
          return {
            ...inner,
            write: (identity, offset, bytes) =>
              (writes += 1) === 1
                ? inner.write(identity, offset, bytes)
                : Effect.andThen(
                    inner.write(
                      identity,
                      offset,
                      bytes.subarray(0, bytes.byteLength / 2),
                    ),
                    StoreFailed.make({ message: "The store is full" }),
                  ),
          };
        };
        const stalled = (inner: Store): Store => {
          let writes = 0;
          return {
            ...inner,
            write: (identity, offset, bytes) =>
              (writes += 1) === 1
                ? inner.write(identity, offset, bytes)
                : Effect.never,
          };
        };
        const head = zeros.subarray(0, 4 * MIB);
        const causes: Record<
          string,
          readonly [
            entry: ZipEntryInput,
            named: Uint8Array,
            options?: DavStandOptions,
            wrap?: (store: Store) => Store,
          ]
        > = {
          inflatesPastItsSize: [
            {
              bytes: head,
              method: 8,
              data: deflateRawSync(zeros),
              centralSizes: { size: 4 * MIB },
              localSizes: { size: 4 * MIB },
            },
            head,
          ],
          brokenDeflate: [{ bytes: file, method: 8, data: broken }, file],
          connectionLost: [plain, file, { offlineFrom: 3 + 12 }],
          storeFull: [plain, file, {}, full],
          otherMd5: [{ bytes: other }, file],
          interrupted: [plain, file, {}, stalled],
        };
        const cases = yield* Effect.forEach(
          Object.entries(causes),
          ([cause, [entry, named, options, wrap]]) =>
            davFile(entry, named, options).pipe(
              Effect.flatMap((source) =>
                writtenOf(source, wrap, cause === "interrupted"),
              ),
              Effect.map((written) => [cause, written] as const),
            ),
          { concurrency: 1 },
        );
        const none = {
          failed: true,
          wroteFirst: true,
          stored: { kept: 0, notKept: SIZE },
          before: { kept: 0, notKept: SIZE },
          found: false,
        };
        expect(Object.fromEntries(cases)).toEqual({
          inflatesPastItsSize: none,
          brokenDeflate: none,
          connectionLost: none,
          storeFull: none,
          otherMd5: none,
          interrupted: none,
        });
      }),
    60_000,
  );
});

describe("whole downloads of one file", () => {
  const PIECE = 64;

  interface Attempt {
    readonly source: WholeSource;
    /** Each download that the source began: one request to the server. */
    downloads: number;
    /** Done once the piece at `holdAfter` is written. */
    readonly landed: Deferred.Deferred<void>;
    /** The download goes on after `holdAfter` once this is done. */
    readonly gate: Deferred.Deferred<void>;
  }

  /**
   * A whole source of `file` that hands it on in pieces of `PIECE` bytes. It
   * waits for its gate after the piece at `holdAfter` and fails offline at the
   * piece at `failAt`.
   */
  const attempt = Effect.fnUntraced(function* (
    plan: { readonly holdAfter?: number; readonly failAt?: number } = {},
  ) {
    const landed = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const state: Attempt = {
      downloads: 0,
      landed,
      gate,
      source: {
        kind: "whole",
        ...file,
        download: (write) =>
          Effect.gen(function* () {
            state.downloads++;
            for (let piece = 0; piece * PIECE < SIZE; piece++) {
              if (piece === plan.failAt)
                return yield* SourceReadFailed.make({
                  reason: "offline",
                  message: "the stand-in is offline",
                });
              yield* write(BYTES.slice(piece * PIECE, (piece + 1) * PIECE));
              if (piece === plan.holdAfter) {
                yield* Deferred.succeed(landed, undefined);
                yield* Deferred.await(gate);
              }
            }
          }),
      },
    };
    return state;
  });

  /** A store whose owner records name `file`, as Open and Keep leave it before a download. */
  const opened = Effect.gen(function* () {
    const store = yield* makeFileStore(memoryStoreFolder());
    yield* store.open(file, owner);
    yield* store.close(file);
    return store;
  });

  /** Each write of the store in order, by the name of the download that made it. */
  const logged = (store: Store, writes: string[], name: string): Store => ({
    ...store,
    write: (target, offset, bytes) =>
      Effect.andThen(
        Effect.sync(() => void writes.push(name)),
        store.write(target, offset, bytes),
      ),
  });

  const write = (store: Store, download: Attempt) =>
    writeWholeFile({ store, source: download.source, owner });

  const held = (store: Store) =>
    Effect.all(
      {
        whole: whole(store),
        usage: store.usage([]),
        found: Effect.map(store.find(owner.attachmentKey), (found) =>
          Option.isSome(found),
        ),
      },
      { concurrency: 1 },
    );

  const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

  const WHOLE = {
    whole: true,
    usage: { kept: 0, notKept: SIZE },
    found: true,
  };

  /**
   * Starts `first`, waits until its first piece is written, starts
   * `second`, lets both run, and tells how each ended, what the store holds
   * after, and whose writes reached the store in turn (one entry per run of
   * writes of one download).
   */
  const together = Effect.fnUntraced(function* (
    first: Attempt,
    second: Attempt,
  ) {
    const store = yield* opened;
    const writes: string[] = [];
    const one = yield* Effect.forkChild(
      write(logged(store, writes, "first"), first),
    );
    yield* Deferred.await(first.landed);
    const two = yield* Effect.forkChild(
      write(logged(store, writes, "second"), second),
    );
    yield* settle;
    yield* Deferred.succeed(first.gate, undefined);
    yield* Deferred.succeed(second.gate, undefined);
    const firstExit = yield* Fiber.await(one);
    const secondExit = yield* Fiber.await(two);
    const after = yield* held(store);
    return {
      ...after,
      first: Exit.isSuccess(firstExit),
      second: Exit.isSuccess(secondExit),
      turns: writes.filter((name, index) => name !== writes[index - 1]),
    };
  });

  it.effect(
    "keeps a whole file whole and found when a later download of it fails",
    () =>
      Effect.gen(function* () {
        const store = yield* opened;
        const keep = yield* attempt();
        yield* write(store, keep);
        const failing = yield* attempt({ failAt: 1 });
        const exit = yield* Effect.exit(write(store, failing));
        const sequential = yield* held(store);

        const failed = yield* attempt({ holdAfter: 0, failAt: 1 });
        const later = yield* attempt();
        const during = yield* together(failed, later);

        expect({
          sequential: {
            ...sequential,
            succeeded: Exit.isSuccess(exit),
            downloads: failing.downloads,
          },
          during,
        }).toEqual({
          sequential: { ...WHOLE, succeeded: true, downloads: 0 },
          during: {
            ...WHOLE,
            first: false,
            second: true,
            turns: ["first", "second"],
          },
        });
      }),
  );

  it.effect(
    "downloads a file once when two downloads of it start at once, and never writes the two into it together",
    () =>
      Effect.gen(function* () {
        const first = yield* attempt({ holdAfter: 0 });
        const second = yield* attempt();

        const outcome = yield* together(first, second);

        expect({
          ...outcome,
          downloads: first.downloads + second.downloads,
        }).toEqual({
          ...WHOLE,
          first: true,
          second: true,
          turns: ["first"],
          downloads: 1,
        });
      }),
  );

  it.effect(
    "keeps the file whole when the download that started second fails or is interrupted",
    () =>
      Effect.gen(function* () {
        const fails = yield* attempt({ failAt: 1 });
        const running = yield* attempt({ holdAfter: 0 });
        const outcome = yield* together(running, fails);

        const store = yield* opened;
        const first = yield* attempt({ holdAfter: 0 });
        const stops = yield* attempt({ holdAfter: 0 });
        const one = yield* Effect.forkChild(write(store, first));
        yield* Deferred.await(first.landed);
        const two = yield* Effect.forkChild(write(store, stops));
        yield* settle;
        yield* Fiber.interrupt(two);
        yield* Deferred.succeed(first.gate, undefined);
        const firstExit = yield* Fiber.await(one);
        const interrupted = yield* held(store);

        expect({
          fails: { ...outcome, downloads: fails.downloads },
          interrupted: {
            ...interrupted,
            first: Exit.isSuccess(firstExit),
            downloads: stops.downloads,
          },
        }).toEqual({
          fails: {
            ...WHOLE,
            first: true,
            second: true,
            turns: ["first"],
            downloads: 0,
          },
          interrupted: { ...WHOLE, first: true, downloads: 0 },
        });
      }),
  );

  it.effect(
    "leaves none of a failed first download, and the download that waited makes the file whole itself",
    () =>
      Effect.gen(function* () {
        const failing = yield* attempt({ holdAfter: 0, failAt: 1 });
        const second = yield* attempt();
        const one = yield* together(failing, second);

        const bothFirst = yield* attempt({ holdAfter: 0, failAt: 1 });
        const bothSecond = yield* attempt({ failAt: 2 });
        const both = yield* together(bothFirst, bothSecond);

        expect({
          one: { ...one, downloads: second.downloads },
          both,
        }).toEqual({
          one: {
            ...WHOLE,
            first: false,
            second: true,
            turns: ["first", "second"],
            downloads: 1,
          },
          both: {
            whole: false,
            usage: { kept: 0, notKept: 0 },
            found: false,
            first: false,
            second: false,
            turns: ["first", "second"],
          },
        });
      }),
  );

  it.effect(
    "asks the source nothing for a file that the store holds whole",
    () =>
      Effect.gen(function* () {
        const store = yield* opened;
        const first = yield* attempt();
        yield* write(store, first);
        const again = yield* attempt();

        const presence = yield* write(store, again);

        expect({ presence, downloads: again.downloads }).toEqual({
          presence: presenceOf([{ start: 0, end: SIZE }]),
          downloads: 0,
        });
      }),
  );

  it.effect(
    "writes over the part of a file that a crash left, and eviction removes such a part",
    () =>
      Effect.gen(function* () {
        const store = yield* opened;
        yield* store.write(file, 0, BYTES.slice(0, 100));
        const download = yield* attempt();
        yield* write(store, download);
        const rewritten = yield* held(store);

        const crashed = yield* opened;
        yield* crashed.write(file, 0, BYTES.slice(0, 100));
        const eviction = yield* crashed.evict(
          { kind: "fit", limit: 0 },
          { keptItems: [], open: [] },
        );

        expect({
          rewritten: { ...rewritten, downloads: download.downloads },
          evicted: { freed: eviction.freed, usage: eviction.usage },
        }).toEqual({
          rewritten: { ...WHOLE, downloads: 1 },
          evicted: { freed: 100, usage: { kept: 0, notKept: 0 } },
        });
      }),
  );
});
