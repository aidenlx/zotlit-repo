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
import { readPackEntries } from "@zotlit/resource-pack/reader.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";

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
import { packPrompt } from "./pack-prompt.ts";

export class PackEntryRefused extends Schema.TaggedError<
  PackEntryRefused,
  { readonly brand: unique symbol }
>()("PackEntryRefused", {
  label: Schema.String,
  status: Schema.declare<PackBinaryRefusal>(
    (value): value is PackBinaryRefusal =>
      typeof value === "object" && value !== null && "kind" in value,
  ),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return packPrompt(this.status, "idle").text;
  }
}

export interface PackStartFailure {
  readonly detail: string;
  readonly cause?: unknown;
}

export interface ReadyPackEntry {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly companions: readonly Uint8Array<ArrayBuffer>[];
  readonly sha256: string;
  readonly version: string;
}

export interface PackEntrySpec {
  readonly name: string;
  readonly companions?: readonly string[];
  readonly label: string;
  readonly logCategory: readonly [string, ...string[]];
  readonly onPackChange: Effect.Effect<void>;
}

export interface PackStatusApi {
  /** Reads the entry, or joins the read that runs. */
  readonly check: Effect.Effect<PackBinaryStatus>;
  /** What is known without a read of the pack. */
  readonly current: Effect.Effect<PackBinaryStatus | null>;
  readonly changes: Stream.Stream<PackBinaryStatus>;
}

export interface PackEntry extends PackStatusApi {
  readonly state: Effect.Effect<PackEntryState>;
  readonly read: Effect.Effect<ReadyPackEntry, PackEntryRefused>;
  start<A, R>(
    entry: ReadyPackEntry,
    start: Effect.Effect<A, PackStartFailure, R>,
  ): Effect.Effect<A, PackEntryRefused, R>;
}

export const makePackEntry = Effect.fn("PackEntry.make")(function* (
  spec: PackEntrySpec,
) {
  const { name, label, companions = [] } = spec;
  const platform = (yield* ResourcePackPlatform).pandoc;
  const scope = yield* Scope.Scope;
  const turn = yield* Semaphore.make(1);
  const now = yield* SubscriptionRef.make<PackEntryState>({ state: "unread" });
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
      Effect.annotateLogs({ entry: label, reason, ...details }),
      withLogCategory(...spec.logCategory),
      Effect.andThen(
        Effect.fail(
          reason.kind === "pack-absent"
            ? { state: "absent" as const }
            : { state: "refused" as const, reason },
        ),
      ),
    );

  const attempt = Effect.gen(function* () {
    const location = yield* platform.locate;
    if (!location) return yield* refuse({ kind: "pack-absent" });
    const names = [name, ...companions];
    const accepted = names
      .map((entry) => platform.pin(entry))
      .filter((pin) => pin !== null);
    if (accepted.length < names.length)
      return yield* refuse({
        kind: "failed",
        detail: `This ZotLit build accepts no ${label}`,
      });
    const read = yield* Effect.promise(() =>
      readPackEntries(platform.open(location.path), accepted),
    );
    if (!read.ok)
      return yield* refuse(refusalStatus(read.failure), {
        failure: read.failure,
        location,
      });
    const entry: ReadyPackEntry = {
      bytes: read.entries.get(name)!,
      companions: companions.map((other) => read.entries.get(other)!),
      sha256: accepted[0]!.sha256,
      version: location.version,
    };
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
      label,
      status: failureStatus(failure),
      ...(cause !== undefined && { cause }),
    });
  const read = readNow.pipe(
    Effect.mapError((failure) => refusal(failure)),
    Effect.withSpan("PackEntry.read", { attributes: { entry: label } }),
  );
  yield* platform.changes.pipe(
    Stream.runForEach(() =>
      Effect.andThen(spec.onPackChange, Effect.ignore(readNow)),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  const state = Effect.gen(function* () {
    if (isScopeClosed(scope)) return { state: "closed" } as const;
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
        } as const;
        return Effect.andThen(
          settled(failure),
          Effect.fail(refusal(failure, cause)),
        );
      }),
    );
  };

  return {
    state,
    check: check.pipe(Effect.withSpan("PackEntry.check")),
    current: Effect.map(state, (known) => packEntryStatus(known)),
    changes: SubscriptionRef.changes(now).pipe(
      Stream.map((state) => packEntryStatus(state)),
      Stream.filter((status) => status !== null),
      Stream.changesWith(sameStatus),
    ),
    read,
    start,
  } satisfies PackEntry;
});
