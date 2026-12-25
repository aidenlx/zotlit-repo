import { Context, Deferred, Effect, Layer, Scope } from "effect";

import { scheduleBrowserTask } from "./browser-scheduler.ts";

/** Settles after the graph is acquired: a port that opens UI waits for it. */
export class GraphBuilt extends Context.Service<
  GraphBuilt,
  { readonly whenBuilt: Promise<void> }
>()("zotlit/shell/GraphBuilt") {}

export function makeGraphBuilt(): {
  readonly layer: Layer.Layer<GraphBuilt>;
  readonly settle: () => void;
} {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    layer: Layer.succeed(GraphBuilt, { whenBuilt: promise }),
    settle: () => resolve(),
  };
}

/**
 * Start-up work of a layer that nothing reads while the graph builds. It runs
 * once, in the layer's scope: in the first task after the plugin has started,
 * or at the first read of the returned outcome if that comes first. The outcome
 * is a synchronous read once the work has finished.
 */
export const startAfterGraph = Effect.fnUntraced(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.fn.Return<Effect.Effect<A, E>, never, GraphBuilt | Scope.Scope | R> {
  const { whenBuilt } = yield* GraphBuilt;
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
  yield* Effect.promise(() => whenBuilt).pipe(
    Effect.andThen(nextTask),
    Effect.andThen(start),
    Effect.forkIn(scope),
  );
  const read = start.pipe(Effect.andThen(Deferred.await(outcome)));
  return yield* Effect.succeed(read);
});

const nextTask = Effect.callback<void>((resume) => {
  const cancel = scheduleBrowserTask(() => resume(Effect.void));
  return Effect.sync(cancel);
});
