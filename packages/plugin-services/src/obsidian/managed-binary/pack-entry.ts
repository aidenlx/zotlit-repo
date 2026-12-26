import type { PackName } from "#core/managed-binary/resource-pack.ts";
import {
  Effect,
  Fiber,
  Option,
  PubSub,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";
import { readPackEntry } from "@zotlit/resource-pack/reader.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";
import { PackBinaryRefusalSchema } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

import type {
  PackEntryFailure,
  PackEntryOutcome,
  PackEntryState,
} from "./pack-entry-state.ts";
import {
  failureStatus,
  located,
  outcomeOf,
  packEntryStatus,
  readSettled,
  sameStatus,
  startSettled,
} from "./pack-entry-state.ts";
import { ResourcePackPlatform } from "./pack-platform.ts";
import { packStatusSentence } from "./pack-row.ts";

export class PackEntryRefused extends Schema.TaggedError<
  PackEntryRefused,
  { readonly brand: unique symbol }
>()("PackEntryRefused", {
  pack: Schema.Literals(["core", "pandoc"]),
  label: Schema.String,
  status: PackBinaryRefusalSchema,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return packStatusSentence(this.pack, this.status);
  }
}

export interface PackStartFailure {
  readonly detail: string;
  readonly cause?: unknown;
}

export interface ReadyPackEntry {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly sha256: string;
  readonly version: string;
}

export interface PackEntrySpec {
  readonly pack: PackName;
  readonly source: string | PackScript;
  readonly label: string;
  readonly unpinnedMessage?: string;
  readonly noticeOnRefusal?: boolean;
  readonly logCategory?: readonly [string, ...string[]];
  readonly prepare?: (
    entry: ReadyPackEntry,
  ) => Effect.Effect<void, PackStartFailure>;
  /**
   * Reads the entry at each change of the pack, for a status that a view shows.
   * An entry without this is read when a caller asks: on iOS each read fetches
   * the whole pack.
   */
  readonly watched?: boolean;
  readonly onPackChange?: Effect.Effect<void>;
}

export interface PackStatusApi {
  readonly pack: PackName;
  /** Reads the entry, or joins the read that runs. */
  readonly check: Effect.Effect<PackBinaryStatus>;
  /** What is known without a read of the pack. */
  readonly current: Effect.Effect<PackBinaryStatus | null>;
  readonly changes: Stream.Stream<PackBinaryStatus>;
}

export interface PackEntry extends PackStatusApi {
  readonly state: Effect.Effect<PackEntryState>;
  readonly states: Stream.Stream<PackEntryState>;
  readonly read: Effect.Effect<ReadyPackEntry, PackEntryRefused>;
  whenReady(
    waiting: (refusal: PackBinaryRefusal) => Effect.Effect<void>,
  ): Effect.Effect<ReadyPackEntry>;
  start<A, R>(
    entry: ReadyPackEntry,
    start: Effect.Effect<A, PackStartFailure, R>,
  ): Effect.Effect<A, PackEntryRefused, R>;
}

const INLINE = { version: "inline", sha256: "inline" } as const;

export const makePackEntry = Effect.fn("PackEntry.make")(function* (
  spec: PackEntrySpec,
) {
  const { pack, source, label, prepare } = spec;
  const platform = (yield* ResourcePackPlatform)[pack];
  const scope = yield* Scope.Scope;
  const turn = yield* Semaphore.make(1);
  const inline = typeof source !== "string" && source.kind === "inline";
  const now = yield* SubscriptionRef.make<PackEntryState>(
    inline ? { state: "ready", ...INLINE } : { state: "unread" },
  );
  yield* Effect.addFinalizer(() =>
    SubscriptionRef.set(now, { state: "closed" }).pipe(
      Effect.andThen(PubSub.shutdown(now.pubsub)),
    ),
  );

  const refuse = (
    reason: PackBinaryRefusal,
    details: Record<string, unknown> = {},
  ): Effect.Effect<never, PackEntryFailure> =>
    (reason.kind === "pack-absent"
      ? Effect.logDebug("The pack gave no entry")
      : Effect.logWarning("The pack gave no entry")
    ).pipe(
      Effect.annotateLogs({ entry: label, pack, reason, ...details }),
      withLogCategory(...(spec.logCategory ?? ["managed-binary"])),
      Effect.andThen(
        Effect.fail(
          reason.kind === "pack-absent"
            ? { state: "absent" as const }
            : { state: "refused" as const, reason },
        ),
      ),
    );

  const attempt = Effect.gen(function* () {
    if (typeof source !== "string" && source.kind === "inline")
      return { bytes: new TextEncoder().encode(source.text), ...INLINE };
    const location = yield* platform.locate;
    if (!location) return yield* refuse({ kind: "pack-absent" });
    const accepted =
      typeof source === "string" ? platform.pin(source) : source.entry;
    if (!accepted)
      return yield* refuse({
        kind: "failed",
        detail: spec.unpinnedMessage ?? `This ZotLit build accepts no ${label}`,
      });
    const read = yield* Effect.promise(() =>
      readPackEntry(platform.open(location.url), accepted),
    );
    if (!read.ok)
      return yield* refuse(refusalStatus(read.failure), {
        failure: read.failure,
        location,
      });
    const { bytes, sha256 } = read;
    const entry: ReadyPackEntry = { bytes, sha256, version: location.version };
    if (prepare)
      yield* prepare(entry).pipe(
        Effect.mapError(({ detail }): PackEntryFailure => ({
          state: "start-failed",
          sha256,
          detail,
        })),
      );
    return entry;
  });

  const settle = (outcome: PackEntryOutcome) =>
    SubscriptionRef.update(now, (state) => readSettled(state, outcome));
  const readNow: Effect.Effect<ReadyPackEntry, PackEntryFailure> =
    Effect.suspend(() =>
      isScopeClosed(scope)
        ? Effect.interrupt
        : SubscriptionRef.update(now, (state) => ({
            state: "reading" as const,
            previous: outcomeOf(state),
          })).pipe(
            Effect.andThen(attempt),
            Effect.tap(({ version, sha256 }) =>
              settle({ state: "ready", version, sha256 }),
            ),
            Effect.tapError((outcome) => settle(outcome)),
            Effect.tapDefect(() =>
              SubscriptionRef.update(
                now,
                (state) => outcomeOf(state) ?? { state: "unread" as const },
              ),
            ),
            turn.withPermits(1),
            Effect.forkIn(scope, { startImmediately: true }),
            Effect.flatMap((reading) => Fiber.join(reading)),
          ),
    );

  const check: Effect.Effect<PackBinaryStatus> = Effect.suspend(() =>
    SubscriptionRef.getUnsafe(now).state === "reading"
      ? turn.withPermits(1)(Effect.void)
      : Effect.ignore(readNow),
  ).pipe(
    Effect.flatMap(() => {
      const status = packEntryStatus(SubscriptionRef.getUnsafe(now));
      return status ? Effect.succeed(status) : check;
    }),
  );

  const refusal = (failure: PackEntryFailure, cause?: unknown) =>
    PackEntryRefused.make({
      pack,
      label,
      status: failureStatus(failure),
      ...(cause !== undefined && { cause }),
    });
  const read = readNow.pipe(
    Effect.mapError((failure) => refusal(failure)),
    Effect.tapError(({ status }) =>
      spec.noticeOnRefusal ? platform.notice(status) : Effect.void,
    ),
    Effect.withSpan("PackEntry.read", { attributes: { entry: label } }),
  );
  const whenReady: PackEntry["whenReady"] = (waiting) =>
    read.pipe(
      Effect.catch(({ status }) =>
        waiting(status).pipe(
          Effect.andThen(
            SubscriptionRef.changes(now).pipe(
              Stream.filter((state) => {
                if (state.state === "reading") return false;
                const next = packEntryStatus(state);
                return next === null || !sameStatus(next, status);
              }),
              Stream.runHead,
            ),
          ),
          Effect.andThen(whenReady(waiting)),
        ),
      ),
    );

  const forget = turn.withPermits(1)(
    SubscriptionRef.update(now, () => ({ state: "unread" as const })),
  );
  if (!inline)
    yield* platform.changes.pipe(
      Stream.runForEach(() =>
        Effect.andThen(
          spec.onPackChange ?? Effect.void,
          spec.watched ? Effect.ignore(readNow) : forget,
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );

  const state = Effect.gen(function* () {
    if (isScopeClosed(scope)) return { state: "closed" } as const;
    if (inline) return SubscriptionRef.getUnsafe(now);
    const installed = (yield* platform.locate) !== null;
    return yield* SubscriptionRef.updateSomeAndGet(now, (before) => {
      const next = located(before, installed);
      return next === before ? Option.none() : Option.some(next);
    });
  });

  const start: PackEntry["start"] = ({ version, sha256 }, run) => {
    const settled = (outcome: Parameters<typeof startSettled>[1]) =>
      SubscriptionRef.update(now, (state) => startSettled(state, outcome));
    return run.pipe(
      Effect.tap(() => settled({ state: "ready", version, sha256 })),
      Effect.catch(({ detail, cause }) => {
        const failure = {
          state: "start-failed",
          sha256,
          detail,
          restartable: true,
        } as const;
        return Effect.andThen(
          settled(failure),
          Effect.fail(refusal(failure, cause)),
        );
      }),
    );
  };

  return {
    pack,
    state,
    states: SubscriptionRef.changes(now),
    check: check.pipe(Effect.withSpan("PackEntry.check")),
    current: Effect.map(state, (known) => packEntryStatus(known)),
    changes: SubscriptionRef.changes(now).pipe(
      Stream.map((state) => packEntryStatus(state)),
      Stream.filter((status) => status !== null),
      Stream.changesWith(sameStatus),
    ),
    read,
    whenReady,
    start,
  } satisfies PackEntry;
});
