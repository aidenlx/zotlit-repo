import type { Cause, Stream } from "effect";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Scope,
  SubscriptionRef,
} from "effect";

import { scheduleBrowserTask } from "./browser-scheduler.ts";
import { isScopeClosed } from "./effect-scope.ts";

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

export type SettledOutcome<A, E = never> =
  | { readonly state: "ready"; readonly value: A }
  | { readonly state: "failed"; readonly cause: Cause.Cause<E> };

export type DeferredOutcome<A, E = never> =
  | { readonly state: "waiting" }
  | { readonly state: "running" }
  | SettledOutcome<A, E>;

/** What a service gives its readers for a value that it loads after the start. */
export interface DeferredLoad<A, E = never> {
  /** The state now. This read never suspends. */
  readonly outcome: Effect.Effect<DeferredOutcome<A, E>>;
  readonly changes: Stream.Stream<DeferredOutcome<A, E>>;
  /**
   * Starts work that still waits, and gives its value. It is a synchronous read
   * of a settled load, and it interrupts after the layer has closed.
   */
  readonly wait: Effect.Effect<A, E>;
}

/** The side of a load that only the service that owns it holds. */
export interface OwnedLoad<A, E = never> extends DeferredLoad<A, E> {
  /** Makes a settled load ready with the value that `next` gives, if it gives one. */
  replace<E2, R2>(
    next: (
      now: SettledOutcome<A, E>,
    ) => Effect.Effect<Option.Option<A>, E2, R2>,
  ): Effect.Effect<void, E2, R2>;
}

const launchAfterGraph = Effect.fnUntraced(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.fn.Return<OwnedLoad<A, E>, never, GraphBuilt | Scope.Scope | R> {
  const graph = yield* GraphBuilt;
  const scope = yield* Scope.Scope;
  const context = yield* Effect.context<R>();
  const outcome = yield* SubscriptionRef.make<DeferredOutcome<A, E>>({
    state: "waiting",
  });
  yield* Effect.addFinalizer(() => PubSub.shutdown(outcome.pubsub));
  const settled = yield* Deferred.make<void>();
  const settle = (exit: Exit.Exit<A, E>) =>
    (isScopeClosed(scope)
      ? Effect.void
      : SubscriptionRef.set(
          outcome,
          Exit.match(exit, {
            onSuccess: (value) => ({ state: "ready" as const, value }),
            onFailure: (cause) => ({ state: "failed" as const, cause }),
          }),
        )
    ).pipe(Effect.andThen(Deferred.succeed(settled, undefined)));
  const start = SubscriptionRef.modify(outcome, (now) =>
    now.state === "waiting"
      ? [true, { state: "running" as const }]
      : [false, now],
  ).pipe(
    Effect.flatMap((mine) =>
      mine
        ? work.pipe(
            Effect.provideContext(context),
            Effect.onExit((exit) => settle(exit)),
            Effect.forkIn(scope, { startImmediately: true }),
            Effect.asVoid,
          )
        : Effect.void,
    ),
    Effect.uninterruptible,
  );
  const wait: Effect.Effect<A, E> = Effect.suspend(() => {
    if (isScopeClosed(scope)) return Effect.interrupt;
    const now = SubscriptionRef.getUnsafe(outcome);
    switch (now.state) {
      case "waiting":
        return Effect.andThen(start, wait);
      case "running":
        return Effect.andThen(Deferred.await(settled), wait);
      case "ready":
        return Effect.succeed(now.value);
      case "failed":
        return Effect.failCause(now.cause);
    }
  });
  yield* Effect.andThen(graph.started, start).pipe(
    Effect.forkIn(scope, { startImmediately: true }),
  );
  return {
    outcome: SubscriptionRef.get(outcome),
    changes: SubscriptionRef.changes(outcome),
    wait,
    replace: (next) =>
      SubscriptionRef.updateSomeEffect(outcome, (now) =>
        now.state === "waiting" || now.state === "running"
          ? Effect.succeedNone
          : Effect.map(
              next(now),
              Option.map((value) => ({ state: "ready" as const, value })),
            ),
      ),
  };
});

/**
 * Start-up work of a layer that nothing reads while the graph builds. It runs
 * once, in the layer's scope: in the first task after the plugin has started,
 * or at the first wait for it if that comes first.
 */
export const startAfterGraph = Effect.fnUntraced(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.fn.Return<OwnedLoad<A, E>, never, GraphBuilt | Scope.Scope | R> {
  const load = yield* launchAfterGraph(work);
  (yield* GraphBuilt).track(Effect.asVoid(Effect.exit(load.wait)));
  return load;
});

/** Start-up work that nothing reads. */
export const forkAfterGraph = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.asVoid(launchAfterGraph(work));

const nextTask = Effect.callback<void>((resume) => {
  const cancel = scheduleBrowserTask(() => resume(Effect.void));
  return Effect.sync(cancel);
});
