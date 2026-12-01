import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";

import { testEvent, testEvents } from "./event-stream.ts";

describe("testEvent", () => {
  it.effect("signals when a subscriber count holds", () =>
    Effect.gen(function* () {
      const source = testEvent<number>();
      const seen = yield* Deferred.make<number>();
      const subscribed = source.awaitSubscribers((count) => count === 1);
      const fiber = yield* Stream.runForEach(source.stream, (value) =>
        Deferred.succeed(seen, value),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* subscribed;
      source.emit(7);
      const valueResult = yield* Deferred.await(seen);
      expect(valueResult).toBe(7);
      const released = source.awaitSubscribers((count) => count === 0);
      yield* Fiber.interrupt(fiber);
      yield* released;
      expect(source.subscribers).toBe(0);
    }),
  );

  it.effect("resolves at once when the count already holds", () =>
    Effect.gen(function* () {
      const events = testEvents<{ changed: () => void }>(["changed"]);
      yield* events.awaitSubscribers("changed", (count) => count === 0);
      expect(events.subscribers("changed")).toBe(0);
    }),
  );
});
