import type { PartId } from "#worker/attachment-file/layout.ts";
import type {
  FileIdentity,
  RangedSource,
  VerifiedBytes,
} from "#worker/attachment-file/source.ts";
import type {
  AttachmentStore,
  ByteRange,
  Invalidation,
  PresenceMap,
  StoreFailed,
} from "#worker/attachment-file/store.ts";
import type { Scope } from "effect";
import { Clock, Deferred, Effect, Latch, Option, Semaphore } from "effect";

import { exactRange } from "@zotlit/plugin-kernel/worker/byte-range.ts";

import { viewDigest } from "./view-digest.ts";

import {
  rejected,
  requireVerified,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
import {
  missingRanges,
  presenceOf,
  reportCheck,
} from "#worker/attachment-file/store.ts";

export interface PublicationStore extends Omit<
  AttachmentStore["Service"],
  "write" | "commit"
> {
  write(
    file: FileIdentity,
    offset: 0,
    bytes: VerifiedBytes,
  ): Effect.Effect<void, StoreFailed>;
  commit(part: VerifiedBytes<PartId>): Effect.Effect<void, StoreFailed>;
}

export interface StoreBackedSourceOptions {
  readonly store: PublicationStore;
  readonly file: FileIdentity;
  /** What `store.open` answered for `file`. */
  readonly presence: PresenceMap;
  /**
   * The network source of `file`, asked for at the first read that needs it
   * and again after it fails.
   */
  readonly network: Effect.Effect<RangedSource, SourceReadFailed>;
}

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
}

type Planned = Exclude<ReadSegment<Fetch>, { readonly from: "network" }>;

export interface StoreBackedSource extends RangedSource {
  readonly readPart: (
    range: ByteRange,
  ) => Effect.Effect<Uint8Array, SourceReadFailed>;
  readonly idle: Effect.Effect<void>;
}

const lengthOf = (range: ByteRange) => range.end - range.start;

const logRange =
  (range: ByteRange, started: number) =>
  (
    log: (message: string) => Effect.Effect<void>,
    message: string,
    fields: Readonly<Record<string, unknown>> = {},
  ) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      log(message).pipe(
        Effect.annotateLogs({
          begin: range.start,
          end: range.end,
          ms: now - started,
          ...fields,
        }),
      ),
    );

export const watchFile =
  (store: PublicationStore, file: FileIdentity, reset?: () => void) =>
  (onFileRejected: () => void) => {
    const invalidate: Invalidation = (other, check) => {
      if (check._tag !== "Rejected" || other.md5 !== file.md5) return;
      store.invalidations.delete(invalidate);
      reset?.();
      onFileRejected();
    };
    store.invalidations.add(invalidate);
    return () => store.invalidations.delete(invalidate);
  };

export const purgeFile = (
  store: PublicationStore,
  file: FileIdentity,
  rejection: SourceReadFailed["rejection"],
) =>
  store.drop(file, rejection ? "corrupt" : undefined).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "The attachment store could not finish removing a changed file",
      ).pipe(Effect.annotateLogs({ error })),
    ),
    Effect.tap(() =>
      Effect.sync(() => {
        if (rejection) reportCheck(store.invalidations, file, rejection);
      }),
    ),
    Effect.uninterruptible,
  );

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
  const digest = viewDigest(file);
  let reads = 0;
  let storeHits = 0;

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

  const reset = () => {
    inFlight = [];
    presence = presenceOf([]);
    connected = undefined;
    digest.reset();
  };
  const forget = (error: SourceReadFailed) => {
    if (error.reason !== "changed") return Effect.void;
    reset();
    return purgeFile(store, file, error.rejection);
  };

  const checked = (range: ByteRange, bytes: Uint8Array) =>
    exactRange(range, file.size, bytes.byteLength)
      ? Effect.succeed(bytes)
      : Effect.as(requireVerified(rejected("range-end")), bytes);

  const fromNetwork = (range: ByteRange) =>
    network.pipe(
      Effect.flatMap((source) =>
        source.read(range.start, lengthOf(range), "assembly"),
      ),
      Effect.flatMap((bytes) => checked(range, bytes)),
    );

  const settle = (entry: Fetch) =>
    Effect.sync(() => {
      inFlight = inFlight.filter((other) => other !== entry);
      if (inFlight.length === 0) idle.openUnsafe();
    });

  const fetch = (entry: Fetch) =>
    fromNetwork(entry.range).pipe(
      Effect.onExit((exit) =>
        Effect.andThen(settle(entry), Deferred.done(entry.bytes, exit)),
      ),
      Effect.ignore,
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
      const first = reads++ === 0;
      const started = yield* Clock.currentTimeMillis;
      const segments = yield* plan(range);
      if (first)
        yield* logRange(range, started)(
          Effect.logDebug,
          "readRange of a store-backed source started its first read",
          {
            store: segments.filter(({ from }) => from === "store").length,
            network: segments.filter(({ from }) => from === "pending").length,
          },
        );
      const parts = yield* Effect.forEach(
        segments,
        (segment) => partOf(segment),
        { concurrency: "unbounded" },
      );
      const bytes = new Uint8Array(lengthOf(range));
      segments.forEach((segment, index) => {
        bytes.set(parts[index]!, segment.range.start - range.start);
      });
      if (first)
        yield* logRange(range, started)(
          Effect.logDebug,
          "readRange of a store-backed source ended its first read",
        );
      return bytes;
    });

  const fromStore = (range: ByteRange) =>
    Effect.flatMap(Clock.currentTimeMillis, (started) =>
      store.read(file, range.start, lengthOf(range)).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            logRange(range, started)(
              Effect.logWarning,
              "fromStore could not read a range, so the network reads it",
              { error },
            ).pipe(Effect.andThen(fromNetwork(range))),
          onSuccess: (stored) =>
            Option.match(stored, {
              onSome: (bytes) =>
                (storeHits++ === 0
                  ? logRange(range, started)(
                      Effect.logDebug,
                      "fromStore gave its first range from the store",
                    )
                  : Effect.void
                ).pipe(Effect.andThen(checked(range, bytes))),
              onNone: () =>
                logRange(range, started)(
                  Effect.logDebug,
                  "fromStore found no range where the presence map had one, so readRange plans it again",
                ).pipe(
                  Effect.andThen(
                    Effect.suspend(() => {
                      presence = presenceOf([]);
                      return readRange(range);
                    }),
                  ),
                ),
            }),
        }),
      ),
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

  const whole = { start: 0, end: file.size };
  const cache = (bytes: VerifiedBytes) => {
    if (missingRanges(presence, whole).length === 0) return Effect.void;
    return store.write(file, 0, bytes).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          presence = presenceOf([whole]);
        }),
      ),
      Effect.catch((error) =>
        Effect.logWarning("The attachment store did not keep the PDF").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
  };
  const readWhole = readRange(whole).pipe(
    Effect.flatMap((bytes) => digest.whole(bytes)),
    Effect.tap(cache),
    Effect.tapError((error) => forget(error)),
  );

  return {
    kind: "ranged",
    md5: file.md5,
    size: file.size,
    read: (offset, length) =>
      offset === 0 && length === file.size
        ? readWhole
        : readRange({ start: offset, end: offset + length }).pipe(
            Effect.flatMap((bytes) => digest.part(offset, bytes)),
            Effect.tapError((error) => forget(error)),
          ),
    onInvalidated: watchFile(store, file, reset),
    readPart: (range) =>
      range.start === 0 && range.end === file.size
        ? readRange(range).pipe(Effect.flatMap((bytes) => digest.whole(bytes)))
        : readRange(range),
    idle: idle.await,
  };
});
