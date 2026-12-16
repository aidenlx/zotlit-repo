import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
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
  Queue,
  Redacted,
  Schema,
  Scope,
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
  storedPresence,
  wholeKeptItemsOf,
  writeWholeFile,
} from "./keep.ts";
import type { WebDavRoot } from "./webdav.ts";
import { makeWebDav } from "./webdav.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import {
  BytesHeld,
  Md5,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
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
      "counts the bytes that arrived, and never down",
      [
        { kind: "start", done: 16, total: SIZE },
        { kind: "progress", done: 64 },
        { kind: "progress", done: 32 },
      ],
      { state: "running", done: 64, total: SIZE },
    ],
    [
      "leaves the last byte out until it finishes",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "progress", done: SIZE },
      ],
      { state: "running", done: SIZE - 1, total: SIZE },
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
        { kind: "progress", done: 32 },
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
  holdFrom: number;
  failFrom: number;
  readonly gate: Deferred.Deferred<void>;
  /** Takes the index of each read once it waits for `gate`. */
  readonly held: Queue.Queue<number>;
  readonly source: RangedSource;
}

const network = Effect.gen(function* () {
  const gate = yield* Deferred.make<void>();
  const held = yield* Queue.unbounded<number>();
  const state: Network = {
    reads: [],
    inFlight: 0,
    most: 0,
    holdFrom: Number.POSITIVE_INFINITY,
    failFrom: Number.POSITIVE_INFINITY,
    gate,
    held,
    source: {
      kind: "ranged",
      ...file,
      read: (offset, length) =>
        Effect.gen(function* () {
          const index = state.reads.push([offset, offset + length]) - 1;
          state.inFlight++;
          state.most = Math.max(state.most, state.inFlight);
          yield* Effect.yieldNow;
          if (index >= state.holdFrom) {
            yield* Queue.offer(held, index);
            yield* Deferred.await(gate);
          }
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

const fill = (
  store: Store,
  net: Network,
  {
    events = [],
    options = SMALL,
  }: { events?: DownloadEvent[]; options?: KeepOptions } = {},
) =>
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
      options,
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
    "counts the bytes that each range holds as they arrive, once each when the source starts a range again or another read stores the same bytes",
    () =>
      Effect.gen(function* () {
        const store = yield* makeFileStore(memoryStoreFolder());
        yield* store.open(file, owner);
        yield* store.write(file, 0, BYTES.slice(0, 64));
        const net = yield* network;
        const source: RangedSource = {
          ...net.source,
          read: (offset, length) =>
            Effect.gen(function* () {
              const held = yield* BytesHeld;
              yield* held(length / 2);
              yield* Effect.ignore(
                store.write(file, offset, BYTES.slice(offset, offset + length)),
              );
              yield* held(0);
              yield* held(length / 4);
              yield* held(length);
              return BYTES.slice(offset, offset + length);
            }),
        };

        const events = yield* fill(
          store,
          { ...net, source },
          { options: { rangeBytes: 96, concurrentRanges: 1 } },
        );

        expect(events).toEqual([
          { kind: "start", done: 64, total: SIZE },
          { kind: "progress", done: 112 },
          { kind: "progress", done: 160 },
          { kind: "progress", done: 208 },
          { kind: "progress", done: 256 },
          { kind: "finish" },
        ]);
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
      yield* Queue.take(net.held);
      yield* Queue.take(net.held);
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
        const stalls = yield* Queue.unbounded<void>();
        let waiting = 0;
        let most = 0;
        const held: Store = {
          ...store,
          write: (target, offset, bytes) =>
            Effect.suspend(() => {
              waiting++;
              most = Math.max(most, waiting);
              return Queue.offer(stalls, undefined);
            }).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.andThen(store.write(target, offset, bytes)),
              Effect.ensuring(
                Effect.sync(() => {
                  waiting--;
                }),
              ),
            ),
        };

        const running = yield* Effect.forkChild(fill(held, net));
        yield* Queue.take(stalls);
        yield* Queue.take(stalls);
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
        const landed = yield* Queue.unbounded<void>();
        const counted: Store = {
          ...store,
          write: (target, offset, bytes) =>
            store
              .write(target, offset, bytes)
              .pipe(Effect.andThen(Queue.offer(landed, undefined))),
        };

        const running = yield* Effect.forkChild(fill(counted, net));
        yield* Queue.takeN(landed, 4);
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

        const failure = yield* Effect.flip(fill(failing, net, { events }));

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
  /** The end of the file that a ranged read wrote before the download: pdf.js reads the end of a PDF first. */
  const TAIL = 64 * 1024;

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

  /**
   * Writes `source` into a store that `wrap` may change, whose file of the
   * md5 holds the last `TAIL` bytes of `named` from a ranged read, and tells
   * what the store and its folder hold after.
   */
  const writtenOf = Effect.fnUntraced(function* (
    source: WholeSource,
    named: Uint8Array,
    {
      wrap = (store: Store) => store,
      interruptAfterFirst = false,
    }: {
      readonly wrap?: ((store: Store) => Store) | undefined;
      readonly interruptAfterFirst?: boolean;
    },
  ) {
    const folder = memoryStoreFolder();
    const store = yield* makeFileStore(folder);
    yield* store.open(OTHER, OTHER_OWNER);
    yield* store.write(OTHER, 0, BYTES);
    yield* store.close(OTHER);
    const tail = named.byteLength - TAIL;
    yield* store.open(source, DAV_OWNER);
    yield* store.write(source, tail, named.slice(tail));
    yield* store.close(source);
    const landed = yield* Deferred.make<void>();
    let written = 0;
    const fiber = yield* Effect.forkChild(
      writeWholeFile(
        { store: wrap(store), source, owner: DAV_OWNER },
        (offset) =>
          Effect.andThen(
            Effect.sync(() => {
              written = offset;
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
    const data = folder.contents(source.md5) ?? new Uint8Array(0);
    return {
      failed: Exit.isFailure(exit),
      wroteFirst: written > 0,
      usage: yield* store.usage([]),
      presence: yield* storedPresence(store, source, DAV_OWNER),
      tail:
        data.byteLength === named.byteLength &&
        data.subarray(tail).every((byte, i) => byte === named[tail + i]),
      unchecked: data.subarray(0, tail).some((byte) => byte !== 0),
      parts: (yield* folder.names).filter((name) => name.endsWith(".part")),
    };
  });

  it.effect(
    "leaves no byte of a download that fails or stops anywhere in the store, and the ranges that a ranged read wrote and the space in use as they were",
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
            stage: (attempt, offset, bytes) =>
              (writes += 1) === 1
                ? inner.stage(attempt, offset, bytes)
                : Effect.andThen(
                    inner.stage(
                      attempt,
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
            stage: (attempt, offset, bytes) =>
              (writes += 1) === 1
                ? inner.stage(attempt, offset, bytes)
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
                writtenOf(source, named, {
                  wrap,
                  interruptAfterFirst: cause === "interrupted",
                }),
              ),
              Effect.map((written) => [cause, written] as const),
            ),
          { concurrency: 1 },
        );
        const asBefore = (named: Uint8Array) => ({
          failed: true,
          wroteFirst: true,
          usage: { kept: 0, notKept: SIZE + TAIL },
          presence: presence([named.byteLength - TAIL, named.byteLength]),
          tail: true,
          unchecked: false,
          parts: [],
        });
        expect(Object.fromEntries(cases)).toEqual({
          inflatesPastItsSize: asBefore(head),
          brokenDeflate: asBefore(file),
          connectionLost: asBefore(file),
          storeFull: asBefore(file),
          otherMd5: asBefore(file),
          interrupted: asBefore(file),
        });
      }),
    60_000,
  );
});

describe("a whole download beside the file of its md5", () => {
  const PIECE = 64;
  /** The same PDF in a group library, which Zotero storage downloads whole. */
  const GROUP = {
    attachmentKey: "GRP23456",
    itemKey: "GRPKEY23",
    name: "A.pdf",
  };
  /** Another version of the file: what a stale ZIP on a WebDAV server holds. */
  const NEWER = BYTES.map((byte) => byte ^ 0xff);

  interface Download {
    readonly source: WholeSource;
    /** Each download that the source began: one request to the server. */
    downloads: number;
    /** Done once the piece at `holdAfter` is written. */
    readonly landed: Deferred.Deferred<void>;
    /** The download goes on after `holdAfter` once this is done. */
    readonly gate: Deferred.Deferred<void>;
  }

  /**
   * A whole source of `file` that hands on `bytes` in pieces of `PIECE`
   * bytes. It waits for its gate after the piece at `holdAfter` and fails
   * offline at the piece at `failAt`. As a source does after its md5 check,
   * it fails `changed` in place of the last piece when `bytes` are not the
   * file.
   */
  const download = Effect.fnUntraced(function* (
    plan: {
      readonly holdAfter?: number;
      readonly failAt?: number;
      readonly bytes?: Uint8Array;
    } = {},
  ) {
    const bytes = plan.bytes ?? BYTES;
    const landed = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const pieces = SIZE / PIECE;
    const state: Download = {
      downloads: 0,
      landed,
      gate,
      source: {
        kind: "whole",
        ...file,
        download: (write) =>
          Effect.gen(function* () {
            state.downloads++;
            for (let piece = 0; piece < pieces; piece++) {
              if (piece === plan.failAt)
                return yield* SourceReadFailed.make({
                  reason: "offline",
                  message: "the stand-in is offline",
                });
              if (piece === pieces - 1 && bytes !== BYTES)
                return yield* SourceReadFailed.make({
                  reason: "changed",
                  message: "the stand-in holds another file",
                });
              yield* write(bytes.slice(piece * PIECE, (piece + 1) * PIECE));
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

  const write = (store: Store, from: Download, by = GROUP) =>
    writeWholeFile({ store, source: from.source, owner: by });

  const storeWith = Effect.fnUntraced(function* (
    folder: MemoryStoreFolder,
    ...ranges: (readonly [number, number])[]
  ) {
    const store = yield* makeFileStore(folder);
    yield* store.open(file, owner);
    for (const [start, end] of ranges)
      yield* store.write(file, start, BYTES.slice(start, end));
    yield* store.close(file);
    return store;
  });

  const presenceIn = (store: Store) => storedPresence(store, file, owner);

  const held = (store: Store) =>
    Effect.all(
      {
        found: Effect.map(store.find(owner.attachmentKey), (found) =>
          Option.isSome(found),
        ),
        bytes: store.read(file, 0, SIZE),
        presence: presenceIn(store),
        usage: store.usage([owner.itemKey]),
      },
      { concurrency: 1 },
    );

  const WHOLE = {
    found: true,
    bytes: Option.some(BYTES),
    presence: presence([0, SIZE]),
    usage: { kept: SIZE, notKept: 0 },
  };

  const end = (
    how: "fails" | "interrupted",
    from: Download,
    running: Fiber.Fiber<unknown, unknown>,
  ) =>
    how === "fails"
      ? Deferred.succeed(from.gate, undefined)
      : Fiber.interrupt(running);

  const ENDS = ["fails", "interrupted"] as const;

  it.effect(
    "keeps a file whole and found that a ranged read made whole while a whole download of it ran, when that download then fails or is interrupted",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          ENDS,
          (how) =>
            Effect.gen(function* () {
              const store = yield* makeFileStore(memoryStoreFolder());
              const group = yield* download({
                holdAfter: 0,
                ...(how === "fails" && { failAt: 1 }),
              });
              const running = yield* Effect.forkChild(write(store, group));
              yield* Deferred.await(group.landed);
              const net = yield* network;
              yield* fill(store, net);
              yield* end(how, group, running);
              const exit = yield* Fiber.await(running);
              return { failed: Exit.isFailure(exit), ...(yield* held(store)) };
            }),
          { concurrency: 1 },
        );
        expect(outcomes).toEqual([
          { failed: true, ...WHOLE },
          { failed: true, ...WHOLE },
        ]);
      }),
  );

  it.effect(
    "keeps a file whole and found that a later whole download made whole, when a download of it that began first then fails or is interrupted",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          ENDS,
          (how) =>
            Effect.gen(function* () {
              const store = yield* makeFileStore(memoryStoreFolder());
              const open = yield* download({
                holdAfter: 0,
                ...(how === "fails" && { failAt: 1 }),
              });
              const keep = yield* download();
              const opening = yield* Effect.forkChild(write(store, open));
              yield* Deferred.await(open.landed);
              const keeping = yield* Effect.forkChild(
                write(store, keep, owner),
              );
              const kept = yield* Fiber.await(keeping);
              yield* end(how, open, opening);
              const opened = yield* Fiber.await(opening);
              return {
                open: Exit.isSuccess(opened),
                keep: Exit.isSuccess(kept),
                ...(yield* held(store)),
              };
            }),
          { concurrency: 1 },
        );
        expect(outcomes).toEqual([
          { open: false, keep: true, ...WHOLE },
          { open: false, keep: true, ...WHOLE },
        ]);
      }),
  );

  it.effect(
    "lets no byte of another version of the file be read through its md5, before or after its md5 check, so a later ranged read makes the file whole as the library names it",
    () =>
      Effect.gen(function* () {
        const store = yield* storeWith(memoryStoreFolder(), [192, SIZE]);
        const before = yield* presenceIn(store);
        const stale = yield* download({ holdAfter: 1, bytes: NEWER });
        const running = yield* Effect.forkChild(write(store, stale, owner));
        yield* Deferred.await(stale.landed);
        const during = {
          start: yield* store.read(file, 0, 2 * PIECE),
          presence: yield* presenceIn(store),
        };
        yield* Deferred.succeed(stale.gate, undefined);
        const failure = yield* Effect.flip(Fiber.join(running));
        const after = {
          presence: yield* presenceIn(store),
          end: yield* store.read(file, 192, SIZE - 192),
        };
        const net = yield* network;
        yield* fill(store, net);
        const filled = yield* store.read(file, 0, SIZE);

        const folder = memoryStoreFolder();
        const scope = yield* Scope.make();
        const crashed = yield* storeWith(folder, [192, SIZE]).pipe(
          Effect.provideService(Scope.Scope, scope),
        );
        const crashing = yield* download({ holdAfter: 1, bytes: NEWER });
        yield* Effect.forkChild(write(crashed, crashing, owner));
        yield* Deferred.await(crashing.landed);
        yield* Scope.close(scope, Exit.void);
        const restarted = yield* makeFileStore(folder);
        const restartedNet = yield* network;
        yield* fill(restarted, restartedNet);

        expect({
          during,
          failure: failure._tag === "SourceReadFailed" && failure.reason,
          after,
          filled,
          afterCrash: {
            bytes: yield* restarted.read(file, 0, SIZE),
            presence: yield* presenceIn(restarted),
          },
        }).toEqual({
          during: { start: Option.none(), presence: before },
          failure: "changed",
          after: { presence: before, end: Option.some(BYTES.slice(192)) },
          filled: Option.some(BYTES),
          afterCrash: {
            bytes: Option.some(BYTES),
            presence: presence([0, SIZE]),
          },
        });
      }),
  );

  it.effect(
    "writes over no range that a ranged read wrote, and adds no range before its md5 check, whatever it downloads and however it ends",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          [
            ["stale", NEWER, "fails"],
            ["fails", BYTES, "fails"],
            ["interrupted", BYTES, "interrupted"],
          ] as const,
          ([name, bytes, how]) =>
            Effect.gen(function* () {
              const store = yield* storeWith(memoryStoreFolder(), [0, PIECE]);
              const group = yield* download({
                holdAfter: 1,
                bytes,
                ...(name === "fails" && { failAt: 2 }),
              });
              const running = yield* Effect.forkChild(write(store, group));
              yield* Deferred.await(group.landed);
              const during = {
                first: yield* store.read(file, 0, PIECE),
                second: yield* store.read(file, PIECE, PIECE),
                presence: yield* presenceIn(store),
              };
              yield* end(how, group, running);
              const exit = yield* Fiber.await(running);
              return [
                name,
                {
                  during,
                  failed: Exit.isFailure(exit),
                  first: yield* store.read(file, 0, PIECE),
                  presence: yield* presenceIn(store),
                },
              ] as const;
            }),
          { concurrency: 1 },
        );
        const untouched = {
          during: {
            first: Option.some(BYTES.slice(0, PIECE)),
            second: Option.none(),
            presence: presence([0, PIECE]),
          },
          failed: true,
          first: Option.some(BYTES.slice(0, PIECE)),
          presence: presence([0, PIECE]),
        };
        expect(Object.fromEntries(outcomes)).toEqual({
          stale: untouched,
          fails: untouched,
          interrupted: untouched,
        });
      }),
  );

  it.effect(
    "leaves after a crash mid-download bytes that no read of the file finds and that the space in use counts until the next start removes them",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const scope = yield* Scope.make();
        const crashed = yield* storeWith(folder).pipe(
          Effect.provideService(Scope.Scope, scope),
        );
        const before = yield* crashed.usage([]);
        const group = yield* download({ holdAfter: 1 });
        yield* Effect.forkChild(write(crashed, group));
        yield* Deferred.await(group.landed);
        const during = {
          read: yield* crashed.read(file, 0, 2 * PIECE),
          usage: yield* crashed.usage([]),
        };
        const parts = Effect.map(
          folder.names,
          (names) => names.filter((name) => name.endsWith(".part")).length,
        );
        const left = yield* parts;

        yield* makeFileStore(folder);
        const whileHeld = yield* parts;
        yield* Scope.close(scope, Exit.void);
        const restarted = yield* makeFileStore(folder);

        expect({
          before,
          during,
          left,
          whileHeld,
          after: {
            parts: yield* parts,
            read: yield* restarted.read(file, 0, 2 * PIECE),
            usage: yield* restarted.usage([]),
          },
        }).toEqual({
          before: { kept: 0, notKept: 0 },
          during: {
            read: Option.none(),
            usage: { kept: 0, notKept: 2 * PIECE },
          },
          left: 1,
          whileHeld: 1,
          after: {
            parts: 0,
            read: Option.none(),
            usage: { kept: 0, notKept: 0 },
          },
        });
      }),
  );

  it.effect(
    "makes the file whole and byte-equal over the ranges a ranged read wrote, needing its own size once and no more at its commit",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const store = yield* storeWith(folder, [0, PIECE]);
        const before = folder.bytes();
        folder.peak();
        const keep = yield* download();

        const answered = yield* write(store, keep, owner);

        expect({
          answered,
          grew: folder.peak() - before,
          ...(yield* held(store)),
          parts: (yield* folder.names).filter((name) => name.endsWith(".part")),
        }).toEqual({
          answered: presence([0, SIZE]),
          grew: SIZE,
          ...WHOLE,
          parts: [],
        });
      }),
  );

  it.effect(
    "makes a file whole once two whole downloads of it ran at once, each into its own bytes, with none of them left",
    () =>
      Effect.gen(function* () {
        const folder = memoryStoreFolder();
        const store = yield* storeWith(folder);
        const first = yield* download({ holdAfter: 0 });
        const second = yield* download();
        const one = yield* Effect.forkChild(write(store, first));
        yield* Deferred.await(first.landed);
        const two = yield* Effect.forkChild(write(store, second, owner));
        const twoEnded = yield* Fiber.await(two);
        yield* Deferred.succeed(first.gate, undefined);
        const exits = [yield* Fiber.await(one), twoEnded];

        expect({
          succeeded: exits.map(Exit.isSuccess),
          ...(yield* held(store)),
          parts: (yield* folder.names).filter((name) => name.endsWith(".part")),
        }).toEqual({
          succeeded: [true, true],
          ...WHOLE,
          parts: [],
        });
      }),
  );

  it.effect(
    "asks the source nothing for a file that the store holds whole",
    () =>
      Effect.gen(function* () {
        const store = yield* storeWith(memoryStoreFolder());
        const first = yield* download();
        yield* write(store, first);
        const again = yield* download();

        const answered = yield* write(store, again);

        expect({ answered, downloads: again.downloads }).toEqual({
          answered: presence([0, SIZE]),
          downloads: 0,
        });
      }),
  );
});
