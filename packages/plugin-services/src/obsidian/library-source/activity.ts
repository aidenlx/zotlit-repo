import { Clock, Duration, Effect, Queue, Stream } from "effect";

export const IDLE_AFTER = Duration.minutes(15);

export const userActivity = (
  focused: Stream.Stream<boolean>,
  input: Stream.Stream<void>,
): Stream.Stream<boolean> =>
  Stream.callback<boolean>(
    (queue) =>
      Effect.gen(function* () {
        const idleMs = Duration.toMillis(IDLE_AFTER);
        const woke = yield* Queue.sliding<void>(1);
        let focus = false;
        let idleAt = (yield* Clock.currentTimeMillis) + idleMs;
        const show = Effect.map(Clock.currentTimeMillis, (now) =>
          Queue.offerUnsafe(queue, focus && now < idleAt),
        );
        const present = Effect.gen(function* () {
          idleAt = (yield* Clock.currentTimeMillis) + idleMs;
          yield* Queue.offer(woke, undefined);
          yield* show;
        });
        yield* Stream.runForEach(input, () => present).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* Stream.runForEach(focused, (on) => {
          const returned = on && !focus;
          focus = on;
          return returned ? present : show;
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Effect.forever(
          Effect.gen(function* () {
            const left = idleAt - (yield* Clock.currentTimeMillis);
            if (left > 0) return yield* Effect.sleep(left);
            yield* show;
            yield* Queue.take(woke);
          }),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
      }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(Stream.changes);
