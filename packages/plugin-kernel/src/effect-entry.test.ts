import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import * as NativeEffect from "effect/Effect";
import { Scheduler } from "effect/Scheduler";
import { expect, it } from "vitest";

import { browserScheduler } from "./browser-scheduler.ts";
import * as runtime from "./effect-runtime.ts";

it("resolves Effect from effect and effect/Effect to the runtime wrapper", () => {
  expect(Effect.runSync).toBe(runtime.runSync);
  expect(NativeEffect.runSync).toBe(runtime.runSync);
});

effectIt.effect(
  "runs it.effect from @effect/vitest with the browser scheduler",
  () =>
    Effect.gen(function* () {
      expect(yield* Scheduler).toBe(browserScheduler);
    }),
);
