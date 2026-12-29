import { Duration, Effect, Exit, Stream, SubscriptionRef } from "effect";

import { makeWake } from "@zotlit/shared/wait";

export const RECOVERY_DELAY = Duration.minutes(5);
export const LONGEST_RECOVERY_DELAY = Duration.minutes(60);
export const NO_STREAM_INTERVAL = Duration.minutes(60);

export type StreamSignal = "subscribed" | "unsubscribed" | "changed";

export interface ScheduleInputs<RS> {
  readonly active: Stream.Stream<boolean>;
  readonly stream: Stream.Stream<StreamSignal, never, RS>;
  readonly synced: Stream.Stream<number>;
  readonly networkReturns: Stream.Stream<unknown>;
}

interface Plan {
  readonly due: boolean;
  readonly changed: boolean;
  readonly active: boolean;
  readonly subscribed: boolean;
  readonly failures: number;
}

const recoveryDelay = (failures: number) =>
  Math.min(
    Duration.toMillis(RECOVERY_DELAY) * 2 ** (failures - 1),
    Duration.toMillis(LONGEST_RECOVERY_DELAY),
  );

export const runSyncSchedule = Effect.fn("LibrarySource.runSyncSchedule")(
  function* <E, R, RS>(
    sync: (onJoin: Effect.Effect<void>) => Effect.Effect<void, E, R>,
    { active, stream, synced, networkReturns }: ScheduleInputs<RS>,
  ) {
    const plan = yield* SubscriptionRef.make<Plan>({
      due: false,
      changed: false,
      active: false,
      subscribed: false,
      failures: 0,
    });
    const change = (patch: Partial<Plan>) =>
      SubscriptionRef.update(plan, (before) => ({ ...before, ...patch }));
    const until = (holds: (now: Plan) => boolean) =>
      Effect.asVoid(
        Stream.runHead(
          Stream.filter(SubscriptionRef.changes(plan), (now) => holds(now)),
        ),
      );
    yield* Stream.runForEach(active, (on) => change({ active: on })).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Stream.runForEach(stream, (signal) =>
      change(
        signal === "changed"
          ? { due: true, changed: true }
          : { subscribed: signal === "subscribed" },
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Effect.forever(
      Effect.andThen(
        until((now) => !now.subscribed),
        until((now) => now.subscribed).pipe(
          Effect.timeoutOrElse({
            duration: NO_STREAM_INTERVAL,
            orElse: () => change({ due: true }),
          }),
        ),
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Stream.runForEach(Stream.drop(synced, 1), () =>
      change({ failures: 0 }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    const untilNetworkReturns = makeWake(networkReturns);
    yield* Effect.forever(
      Effect.gen(function* () {
        yield* until((now) => now.failures > 0);
        const { failures } = yield* SubscriptionRef.get(plan);
        const failuresAtFire = yield* Effect.raceFirst(
          Effect.as(
            until((now) => now.failures === 0),
            null,
          ),
          Effect.andThen(
            untilNetworkReturns(Effect.sleep(recoveryDelay(failures))),
            SubscriptionRef.modify(plan, (before) => [
              before.failures,
              { ...before, due: true },
            ]),
          ),
        );
        if (failuresAtFire !== null)
          yield* until((now) => now.failures !== failuresAtFire);
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    const run = (onJoin: Effect.Effect<void>) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(sync(onJoin));
        yield* SubscriptionRef.update(plan, (before) => ({
          ...before,
          failures: Exit.isSuccess(exit) ? 0 : before.failures + 1,
        }));
      });
    yield* run(Effect.void);
    for (;;) {
      yield* until((now) => now.due && now.active);
      const changed = yield* SubscriptionRef.modify(plan, (before) => [
        before.changed,
        { ...before, due: false, changed: false },
      ]);
      yield* run(changed ? change({ due: true, changed: true }) : Effect.void);
    }
  },
);
