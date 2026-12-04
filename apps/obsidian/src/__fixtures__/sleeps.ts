import { Clock, Effect, Stream, SubscriptionRef } from "effect";
import { vi } from "vitest";

export const countSleeps = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const sleeps = yield* SubscriptionRef.make(0);
  const sleep = clock.sleep.bind(clock);
  vi.spyOn(clock, "sleep").mockImplementation((duration) =>
    Effect.andThen(
      SubscriptionRef.update(sleeps, (count) => count + 1),
      sleep(duration),
    ),
  );
  return (count: number) =>
    SubscriptionRef.changes(sleeps).pipe(
      Stream.filter((armed) => armed >= count),
      Stream.take(1),
      Stream.runDrain,
    );
});
