import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { countSleeps } from "./sleeps.ts";

it.effect("waits until the given number of sleeps is armed", () =>
  Effect.gen(function* () {
    const armed = yield* countSleeps;
    const first = yield* Effect.forkChild(Effect.sleep("10 millis"));
    const second = yield* Effect.forkChild(Effect.sleep("20 millis"));
    yield* armed(2);
    yield* TestClock.adjust("20 millis");
    yield* Fiber.join(first);
    yield* Fiber.join(second);
  }),
);

it.effect("leaves a sleep that is not yet armed unanswered", () =>
  Effect.gen(function* () {
    const armed = yield* countSleeps;
    const waiting = yield* Effect.forkChild(armed(1), { startImmediately: true });
    expect(waiting.pollUnsafe()).toBeUndefined();
    const sleeping = yield* Effect.forkChild(Effect.sleep("10 millis"));
    yield* Fiber.join(waiting);
    yield* TestClock.adjust("10 millis");
    yield* Fiber.join(sleeping);
  }),
);
