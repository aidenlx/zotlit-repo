import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";

import { makeGraphBuilt, startAfterGraph } from "./graph-built.ts";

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
});
