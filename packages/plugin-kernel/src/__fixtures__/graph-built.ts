import { Effect, Layer, Stream } from "effect";

import { GraphBuilt, graphBuiltOf } from "#graph-built.ts";
import type { DeferredLoad, DeferredOutcome } from "#graph-built.ts";

/** A plugin that has already started: start-up work that waits for it starts while its layer builds. */
export const layerBuiltGraph = Layer.sync(GraphBuilt, () =>
  graphBuiltOf(Promise.resolve(), Effect.void),
);

/** A load that stays in one state. */
export function fixedLoad<A, E = never>(
  outcome: DeferredOutcome<A, E>,
): DeferredLoad<A, E> {
  return {
    outcome: Effect.succeed(outcome),
    changes: Stream.make(outcome),
    wait:
      outcome.state === "ready"
        ? Effect.succeed(outcome.value)
        : outcome.state === "failed"
          ? Effect.failCause(outcome.cause)
          : Effect.never,
  };
}

/** The changes of a ready load that gives a new value at each event. */
export const readyChanges = (events: Stream.Stream<unknown>) =>
  Stream.concat(Stream.make(null), events).pipe(
    Stream.map(() => ({ state: "ready" as const, value: null })),
  );
