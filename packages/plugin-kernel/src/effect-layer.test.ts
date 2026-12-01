import { it } from "@effect/vitest";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { Scheduler } from "effect/Scheduler";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { browserScheduler } from "./browser-scheduler.ts";
import { buildRuntime } from "./effect-layer.ts";

class Probe extends Context.Service<Probe, { value: number }>()(
  "zotlit/effect-layer/Probe",
) {}

it.effect("runs its fibers on the browser scheduler", () =>
  Effect.gen(function* () {
    const stack = yield* Effect.acquireDisposable(
      Effect.promise(async () => new AsyncDisposableStack()),
    );
    const runtime = buildRuntime(Layer.succeed(Probe, { value: 1 }), stack);

    const scheduler = yield* Effect.promise(() =>
      runtime.runPromise(Scheduler),
    );

    expect(scheduler).toBe(browserScheduler);
  }),
);

it.effect("reads the loaded value synchronously after the graph builds", () =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const started = yield* Deferred.make<void>();
    const probe = { value: 0 };
    const layer = Layer.effect(
      Probe,
      Effect.gen(function* () {
        yield* Deferred.succeed(started, undefined);
        yield* Effect.sleep("1 second");
        probe.value = 42;
        return probe;
      }),
    ).pipe(Layer.provide(Layer.succeedContext(context)));

    const pending = yield* Effect.forkChild(
      Effect.promise(async () => {
        await using stack = new AsyncDisposableStack();
        const runtime = buildRuntime(layer, stack);
        await runtime.context();
        return runtime.runSync(Probe.use(Effect.succeed)).value;
      }),
    );

    yield* Deferred.await(started);
    expect(probe.value).toBe(0);
    yield* TestClock.adjust("1 second");

    const pendingResult = yield* Fiber.join(pending);
    expect(pendingResult).toBe(42);
  }),
);

it.effect("unwinds the startup stack before rejecting a failed graph", () =>
  Effect.gen(function* () {
    const error = new Error("first load failed");
    const released: string[] = [];
    const layer = Layer.effect(
      Probe,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released.push("layer");
          }),
        );
        yield* Effect.promise(() => Promise.resolve());
        return yield* cannotFail("The test layer dies on purpose", error);
      }),
    );

    const exit = yield* Effect.exit(
      Effect.promise(async () => {
        await using stack = new AsyncDisposableStack();
        stack.defer(() => {
          released.push("startup");
        });
        const runtime = buildRuntime(layer, stack);
        await runtime.context();
      }),
    );

    expect(
      Exit.isFailure(exit) && (Cause.squash(exit.cause) as Error).cause,
    ).toBe(error);
    expect(released).toEqual(["layer", "startup"]);
  }),
);
