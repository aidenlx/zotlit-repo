import { Context, Deferred, Effect, Layer, Scope } from "effect";

import { scheduleBrowserTask } from "./browser-scheduler.ts";

export class GraphBuilt extends Context.Service<
  GraphBuilt,
  {
    /** Settles after the graph is acquired: a port that opens UI waits for it. */
    readonly whenBuilt: Promise<void>;
    /** Completes in the first task after the plugin has started. */
    readonly started: Effect.Effect<void>;
    readonly track: (outcome: Effect.Effect<void>) => void;
    /**
     * Completes after the work of each startAfterGraph has finished, so that a
     * synchronous read of its outcome then succeeds.
     */
    readonly outcomesReady: Effect.Effect<void>;
  }
>()("zotlit/shell/GraphBuilt") {}

export function graphBuiltOf(
  whenBuilt: Promise<void>,
  started: Effect.Effect<void>,
): GraphBuilt["Service"] {
  const outcomes: Effect.Effect<void>[] = [];
  return {
    whenBuilt,
    started,
    track: (outcome) => {
      outcomes.push(outcome);
    },
    outcomesReady: Effect.suspend(() =>
      Effect.all(outcomes, { concurrency: "unbounded", discard: true }),
    ),
  };
}

export function makeGraphBuilt(): {
  readonly layer: Layer.Layer<GraphBuilt>;
  readonly settle: () => void;
} {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    layer: Layer.succeed(
      GraphBuilt,
      graphBuiltOf(
        promise,
        Effect.promise(() => promise).pipe(Effect.andThen(nextTask)),
      ),
    ),
    settle: () => resolve(),
  };
}

const launchAfterGraph = Effect.fnUntraced(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
) {
  const graph = yield* GraphBuilt;
  const scope = yield* Scope.Scope;
  const context = yield* Effect.context<R>();
  const outcome = yield* Deferred.make<A, E>();
  let started = false;
  const start = Effect.suspend(() => {
    if (started) return Effect.void;
    started = true;
    return work.pipe(
      Effect.provideContext(context),
      Effect.onExit((exit) => Deferred.done(outcome, exit)),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid,
    );
  });
  yield* Effect.andThen(graph.started, start).pipe(
    Effect.forkIn(scope, { startImmediately: true }),
  );
  return { graph, outcome, start };
});

/**
 * Start-up work of a layer that nothing reads while the graph builds. It runs
 * once, in the layer's scope: in the first task after the plugin has started,
 * or at the first read of the returned outcome if that comes first. The outcome
 * is a synchronous read once the work has finished, and GraphBuilt.outcomesReady
 * waits for it.
 */
export const startAfterGraph = Effect.fnUntraced(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.fn.Return<Effect.Effect<A, E>, never, GraphBuilt | Scope.Scope | R> {
  const { graph, outcome, start } = yield* launchAfterGraph(work);
  graph.track(Effect.asVoid(Effect.exit(Deferred.await(outcome))));
  return yield* Effect.succeed(
    start.pipe(Effect.andThen(Deferred.await(outcome))),
  );
});

/** Start-up work that nothing reads: GraphBuilt.outcomesReady does not wait for it. */
export const forkAfterGraph = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.asVoid(launchAfterGraph(work));

const nextTask = Effect.callback<void>((resume) => {
  const cancel = scheduleBrowserTask(() => resume(Effect.void));
  return Effect.sync(cancel);
});
