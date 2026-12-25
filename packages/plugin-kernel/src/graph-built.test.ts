import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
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
  const outcome = yield* startAfterGraph(
    Effect.sync(() => ++runs.count).pipe(
      Effect.tap(() => Deferred.succeed(done, undefined)),
    ),
  ).pipe(Effect.provide(graph.layer));
  return { graph, runs, done, outcome };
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
        const { graph, runs, outcome } = yield* counted;
        const first = yield* outcome;
        expect(first).toBe(1);
        graph.settle();
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        const again = yield* outcome;
        expect(again).toBe(1);
        expect(runs.count).toBe(1);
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
