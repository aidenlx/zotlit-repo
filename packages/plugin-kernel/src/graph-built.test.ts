import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";

import {
  forkAfterGraph,
  GraphBuilt,
  makeGraphBuilt,
  startAfterGraph,
} from "./graph-built.ts";

const counted = Effect.gen(function* () {
  const graph = makeGraphBuilt();
  const runs = { count: 0 };
  const done = yield* Deferred.make<void>();
  const load = yield* startAfterGraph(
    Effect.sync(() => ++runs.count).pipe(
      Effect.tap(() => Deferred.succeed(done, undefined)),
    ),
  ).pipe(Effect.provide(graph.layer));
  return { graph, runs, done, load };
});

describe("startAfterGraph", () => {
  it.effect("starts the work once the graph is built, with no read", () =>
    Effect.gen(function* () {
      const { graph, runs, done } = yield* counted;
      expect(runs.count).toBe(0);
      graph.settle();
      yield* Deferred.await(done);
      expect(runs.count).toBe(1);
    }),
  );

  it.effect(
    "starts the work at a read before the graph is built, and runs it once",
    () =>
      Effect.gen(function* () {
        const { graph, runs, load } = yield* counted;
        const first = yield* load.wait;
        expect(first).toBe(1);
        graph.settle();
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        const again = yield* load.wait;
        expect(again).toBe(1);
        expect(runs.count).toBe(1);
      }),
  );

  it.effect("tells its state at each point, and wakes each waiter once", () =>
    Effect.gen(function* () {
      const graph = makeGraphBuilt();
      const release = yield* Deferred.make<string>();
      const load = yield* startAfterGraph(Deferred.await(release)).pipe(
        Effect.provide(graph.layer),
      );
      const before = yield* load.outcome;
      expect(before).toEqual({ state: "waiting" });
      const waiting = yield* load.wait.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const running = yield* load.outcome;
      expect(running).toEqual({ state: "running" });
      yield* Deferred.succeed(release, "read");
      const joined = yield* Fiber.join(waiting);
      expect(joined).toBe("read");
      const ready = yield* load.outcome;
      expect(ready).toEqual({ state: "ready", value: "read" });
    }),
  );

  it.effect("keeps the cause of work that failed, for each later wait", () =>
    Effect.gen(function* () {
      const graph = makeGraphBuilt();
      const load = yield* startAfterGraph(Effect.fail("locked")).pipe(
        Effect.provide(graph.layer),
      );
      const error = yield* Effect.flip(load.wait);
      expect(error).toBe("locked");
      const failed = yield* load.outcome;
      expect(failed).toEqual({
        state: "failed",
        cause: Cause.fail("locked"),
      });
      const again = yield* Effect.flip(load.wait);
      expect(again).toBe("locked");
    }),
  );

  it.effect("lets the owner replace a settled value, and no other", () =>
    Effect.gen(function* () {
      const graph = makeGraphBuilt();
      const load = yield* startAfterGraph(Effect.succeed(1)).pipe(
        Effect.provide(graph.layer),
      );
      const next = load.replace((now) =>
        Effect.succeed(
          now.state === "ready" ? Option.some(now.value + 1) : Option.none(),
        ),
      );
      yield* next;
      const untouched = yield* load.outcome;
      expect(untouched).toEqual({ state: "waiting" });
      yield* load.wait;
      yield* next;
      const replaced = yield* load.wait;
      expect(replaced).toBe(2);
    }),
  );

  it.effect(
    "interrupts a wait and publishes no failure when the layer closes",
    () =>
      Effect.gen(function* () {
        const graph = makeGraphBuilt();
        const scope = yield* Scope.make();
        const load = yield* startAfterGraph(Effect.never).pipe(
          Effect.provide(graph.layer),
          Scope.provide(scope),
        );
        const waiting = yield* load.wait.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Scope.close(scope, Exit.void);
        const exit = yield* Fiber.await(waiting);
        expect(Exit.hasInterrupts(exit)).toBe(true);
        const state = yield* load.outcome;
        expect(state).toEqual({ state: "running" });
        const later = yield* Effect.exit(load.wait);
        expect(Exit.hasInterrupts(later)).toBe(true);
      }),
  );

  it.effect(
    "settles after the work of each startAfterGraph, and not after forkAfterGraph",
    () =>
      Effect.gen(function* () {
        const graph = makeGraphBuilt();
        const context = yield* Layer.build(graph.layer);
        const { outcomesReady } = Context.get(context, GraphBuilt);
        const running = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* forkAfterGraph(Effect.never).pipe(
          Effect.provideContext(context),
        );
        yield* startAfterGraph(
          Deferred.succeed(running, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
        ).pipe(Effect.provideContext(context), Effect.asVoid);
        const waiting = yield* outcomesReady.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        graph.settle();
        yield* Deferred.await(running);
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(waiting);
      }),
  );
});
