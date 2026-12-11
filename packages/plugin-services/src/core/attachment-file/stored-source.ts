import type {
  FileIdentity,
  RangedSource,
} from "#worker/attachment-file/source.ts";
import type {
  AttachmentStore,
  ByteRange,
  PresenceMap,
} from "#worker/attachment-file/store.ts";
import type { Scope } from "effect";
import { Deferred, Effect, Exit, Latch, Option, Semaphore } from "effect";

import { SourceReadFailed } from "#worker/attachment-file/source.ts";
import {
  missingRanges,
  presenceOf,
  withRange,
} from "#worker/attachment-file/store.ts";

/**
 * The file that a store-backed source reads: the store answers the ranges it
 * holds, and `network` answers the rest.
 *
 * - Presence is the byte ranges of the store's `PresenceMap`, as written.
 *   pdf.js asks for whole 64 KiB chunks and merges the chunks that touch, so
 *   the ranges stay on that grid with no widening of a fetch.
 * - A read asks the network for the parts that are neither present nor in
 *   flight. A part that another read is fetching waits for that one request.
 * - Fetched bytes reach the read before the store, so a page read never waits
 *   for a write. A failed write leaves the range missing, so a later read asks
 *   for it again.
 * - `fill` ends when its range is in the store: a fetch it starts or joins
 *   holds its bytes until the write has ended.
 * - Each read returns a new buffer, because pdf.js takes ownership of it.
 * - Nothing is fetched that no read asked for.
 * - `idle` waits until each fetch in flight has reached the store or failed.
 */
export interface StoreBackedSourceOptions {
  readonly store: AttachmentStore["Service"];
  readonly file: FileIdentity;
  /** What `store.open` answered for `file`. */
  readonly presence: PresenceMap;
  /**
   * The network source of `file`, asked for at the first read that needs it
   * and again after it fails.
   */
  readonly network: Effect.Effect<RangedSource, SourceReadFailed>;
}

/** One part of a read, in file order, with where its bytes come from. */
export type ReadSegment<Pending> =
  | { readonly from: "store"; readonly range: ByteRange }
  | {
      readonly from: "pending";
      readonly range: ByteRange;
      readonly pending: Pending;
    }
  | { readonly from: "network"; readonly range: ByteRange };

function coverGap<Pending extends { readonly range: ByteRange }>(
  gap: ByteRange,
  pending: readonly Pending[],
): ReadSegment<Pending>[] {
  const segments: ReadSegment<Pending>[] = [];
  const overlapping = pending
    .filter(({ range }) => range.end > gap.start && range.start < gap.end)
    .sort((a, b) => a.range.start - b.range.start);
  let cursor = gap.start;
  for (const entry of overlapping) {
    const start = Math.max(cursor, entry.range.start);
    const end = Math.min(gap.end, entry.range.end);
    if (start > cursor)
      segments.push({ from: "network", range: { start: cursor, end: start } });
    if (end > start)
      segments.push({ from: "pending", range: { start, end }, pending: entry });
    cursor = Math.max(cursor, end);
  }
  if (cursor < gap.end)
    segments.push({ from: "network", range: { start: cursor, end: gap.end } });
  return segments;
}

/** Splits `range` into what the store holds, what is in flight and what is not. */
export function planRead<Pending extends { readonly range: ByteRange }>(
  presence: PresenceMap,
  pending: readonly Pending[],
  range: ByteRange,
): readonly ReadSegment<Pending>[] {
  const segments: ReadSegment<Pending>[] = [];
  let cursor = range.start;
  for (const gap of missingRanges(presence, range)) {
    if (gap.start > cursor)
      segments.push({
        from: "store",
        range: { start: cursor, end: gap.start },
      });
    segments.push(...coverGap(gap, pending));
    cursor = gap.end;
  }
  if (cursor < range.end)
    segments.push({ from: "store", range: { start: cursor, end: range.end } });
  return segments;
}

interface Fetch {
  readonly range: ByteRange;
  readonly bytes: Deferred.Deferred<Uint8Array, SourceReadFailed>;
  /** Done when the write of the bytes ended, or the fetch failed. */
  readonly settled: Deferred.Deferred<void>;
}

type Planned = Exclude<ReadSegment<Fetch>, { readonly from: "network" }>;

export interface StoreBackedSource extends RangedSource {
  /** Fetches what the store lacks of the range and ends once it is written. */
  readonly fill: (range: ByteRange) => Effect.Effect<void, SourceReadFailed>;
  readonly idle: Effect.Effect<void>;
}

const lengthOf = (range: ByteRange) => range.end - range.start;

/**
 * The ranged source of `file` that reads through the store. A fetch runs in
 * the scope, so a read that stops waiting leaves it to finish for the others
 * and for the store.
 */
export const storeBackedSource = Effect.fnUntraced(function* (
  options: StoreBackedSourceOptions,
): Effect.fn.Return<StoreBackedSource, never, Scope.Scope> {
  const { store, file } = options;
  const scope = yield* Effect.scope;
  const connecting = yield* Semaphore.make(1);
  let presence = options.presence;
  let inFlight: readonly Fetch[] = [];
  const idle = yield* Latch.make(true);
  let connected: RangedSource | undefined;
  let dropped = false;

  const network = connecting.withPermits(1)(
    Effect.suspend(() =>
      connected
        ? Effect.succeed(connected)
        : Effect.flatMap(options.network, (source) =>
            source.md5 === file.md5 && source.size === file.size
              ? Effect.sync(() => (connected = source))
              : Effect.fail(
                  SourceReadFailed.make({
                    reason: "changed",
                    message: "The network holds another file now.",
                  }),
                ),
          ),
    ),
  );

  const forget = Effect.suspend(() => {
    presence = presenceOf([]);
    if (dropped) return Effect.void;
    dropped = true;
    return store
      .drop(file)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("The attachment store kept a changed file").pipe(
            Effect.annotateLogs({ error }),
          ),
        ),
      );
  });

  const fromNetwork = (range: ByteRange) =>
    network.pipe(
      Effect.flatMap((source) => source.read(range.start, lengthOf(range))),
      Effect.tapError((error) =>
        error.reason === "changed" ? forget : Effect.void,
      ),
    );

  const keep = (range: ByteRange, bytes: Uint8Array) =>
    store.write(file, range.start, bytes).pipe(
      Effect.andThen(
        Effect.sync(() => {
          presence = withRange(presence, range);
        }),
      ),
      Effect.catch((error) =>
        Effect.logWarning("The attachment store did not keep a range").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );

  const settle = (entry: Fetch) =>
    Effect.sync(() => {
      inFlight = inFlight.filter((other) => other !== entry);
      if (inFlight.length === 0) idle.openUnsafe();
      Deferred.doneUnsafe(entry.settled, Exit.void);
    });

  const fetch = (entry: Fetch) =>
    fromNetwork(entry.range).pipe(
      Effect.onExit((exit) =>
        Effect.andThen(
          Exit.isFailure(exit) ? settle(entry) : Effect.void,
          Deferred.done(entry.bytes, exit),
        ),
      ),
      Effect.flatMap((bytes) => keep(entry.range, bytes)),
      Effect.ignore,
      Effect.ensuring(settle(entry)),
    );

  const plan = (range: ByteRange) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const started: Fetch[] = [];
        const planned = planRead(presence, inFlight, range).map(
          (segment): Planned => {
            if (segment.from !== "network") return segment;
            const entry: Fetch = {
              range: segment.range,
              bytes: Deferred.makeUnsafe(),
              settled: Deferred.makeUnsafe(),
            };
            started.push(entry);
            return { from: "pending", range: segment.range, pending: entry };
          },
        );
        inFlight = [...inFlight, ...started];
        if (started.length > 0) idle.closeUnsafe();
        return Effect.forEach(
          started,
          (entry) => Effect.forkIn(fetch(entry), scope),
          { concurrency: 1, discard: true },
        ).pipe(Effect.as(planned));
      }),
    );

  const readRange = (
    range: ByteRange,
  ): Effect.Effect<Uint8Array, SourceReadFailed> =>
    Effect.gen(function* () {
      const segments = yield* plan(range);
      const parts = yield* Effect.forEach(
        segments,
        (segment) => partOf(segment),
        { concurrency: "unbounded" },
      );
      const bytes = new Uint8Array(lengthOf(range));
      segments.forEach((segment, index) => {
        bytes.set(parts[index]!, segment.range.start - range.start);
      });
      return bytes;
    });

  const fromStore = (range: ByteRange) =>
    store.read(file, range.start, lengthOf(range)).pipe(
      Effect.matchEffect({
        onFailure: () => fromNetwork(range),
        onSuccess: (stored) =>
          Option.match(stored, {
            onSome: (bytes) => Effect.succeed<Uint8Array>(bytes),
            onNone: () =>
              Effect.suspend(() => {
                presence = presenceOf([]);
                return readRange(range);
              }),
          }),
      }),
    );

  const partOf = (segment: Planned) =>
    segment.from === "store"
      ? fromStore(segment.range)
      : Effect.map(Deferred.await(segment.pending.bytes), (bytes) =>
          bytes.subarray(
            segment.range.start - segment.pending.range.start,
            segment.range.end - segment.pending.range.start,
          ),
        );

  return {
    kind: "ranged",
    md5: file.md5,
    size: file.size,
    read: (offset, length) =>
      readRange({ start: offset, end: offset + length }),
    fill: (range) =>
      Effect.flatMap(plan(range), (segments) =>
        Effect.forEach(
          segments,
          (segment) =>
            segment.from === "store"
              ? Effect.void
              : Deferred.await(segment.pending.bytes).pipe(
                  Effect.andThen(Deferred.await(segment.pending.settled)),
                ),
          { concurrency: 1, discard: true },
        ),
      ),
    idle: idle.await,
  };
});
