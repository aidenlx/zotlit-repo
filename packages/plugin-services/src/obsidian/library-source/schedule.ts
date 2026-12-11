import {
  Duration,
  Effect,
  Exit,
  Option,
  Stream,
  SubscriptionRef,
} from "effect";

export const RECOVERY_DELAY = Duration.minutes(5);
export const NO_STREAM_INTERVAL = Duration.minutes(60);

export type StreamSignal = "subscribed" | "unsubscribed" | "changed";

export interface ScheduleInputs<RS> {
  readonly active: Stream.Stream<boolean>;
  readonly stream: Stream.Stream<StreamSignal, never, RS>;
  readonly synced: Stream.Stream<number>;
}

interface Plan {
  readonly due: boolean;
  readonly active: boolean;
  readonly subscribed: boolean;
}

export const runSyncSchedule = Effect.fn("LibrarySource.runSyncSchedule")(
  function* <E, R, RS>(
    sync: Effect.Effect<void, E, R>,
    { active, stream, synced }: ScheduleInputs<RS>,
  ) {
    const plan = yield* SubscriptionRef.make<Plan>({
      due: false,
      active: false,
      subscribed: false,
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
          ? { due: true }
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
    const run = Effect.gen(function* () {
      const exit = yield* Effect.exit(sync);
      if (Exit.isSuccess(exit)) return;
      const head = yield* Stream.runHead(synced);
      const seen = Option.getOrElse(head, () => 0);
      yield* Stream.runHead(
        Stream.filter(synced, (count) => count > seen),
      ).pipe(
        Effect.timeoutOrElse({
          duration: RECOVERY_DELAY,
          orElse: () => change({ due: true }),
        }),
        Effect.forkScoped({ startImmediately: true }),
      );
    });
    yield* run;
    for (;;) {
      yield* until((now) => now.due && now.active);
      yield* change({ due: false });
      yield* run;
    }
  },
);
