import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { MixedScheduler, Scheduler } from "effect/Scheduler";
import type * as Scope from "effect/Scope";

export function scheduleBrowserTask(task: () => void): () => void {
  const { port1, port2 } = new MessageChannel();
  const close = () => {
    port1.onmessage = null;
    port1.close();
    port2.close();
  };
  port1.onmessage = () => {
    close();
    task();
  };
  port2.postMessage(null);
  return close;
}

export const browserScheduler: MixedScheduler = new MixedScheduler(
  "async",
  scheduleBrowserTask,
);

export const readerServices: Context.Context<never> = Context.make(
  Scheduler,
  browserScheduler,
);

export function forkIn<A, E>(
  scope: Scope.Scope,
  effect: Effect.Effect<A, E>,
  options?: { readonly signal?: AbortSignal },
): Fiber.Fiber<A, E> {
  return Fiber.runIn(
    Effect.runForkWith(readerServices)(effect, options),
    scope,
  );
}

export function answerInterrupt<A, E, B>(
  effect: Effect.Effect<A, E>,
  answer: () => B,
): Effect.Effect<A | B, E> {
  return effect.pipe(
    Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Effect.sync(answer)),
  );
}

export function reportFailure<A, E>(
  effect: Effect.Effect<A, E>,
  report: (error: unknown) => void,
): Effect.Effect<A | void, E> {
  return effect.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.sync(() => report(Cause.squash(cause))),
    ),
  );
}

export interface LatestSlot {
  readonly join: <A>(
    scope: Scope.Scope,
    effect: Effect.Effect<A>,
  ) => Effect.Effect<A | "superseded" | "no-document">;
  readonly supersede: () => void;
  readonly release: () => void;
}

export function latestSlot(): LatestSlot {
  let current: (() => void) | null = null;
  const supersede = () => current?.();
  return {
    join: (scope, effect) => {
      supersede();
      let superseded = false;
      let running: Fiber.Fiber<unknown, unknown> | null = null;
      current = () => {
        superseded = true;
        running?.interruptUnsafe();
      };
      const fiber = forkIn(
        scope,
        Effect.withFiber((self) => {
          running = self;
          return effect;
        }),
      );
      return answerInterrupt(Fiber.join(fiber), () =>
        superseded ? ("superseded" as const) : ("no-document" as const),
      );
    },
    supersede,
    release: () => {
      current = null;
    },
  };
}

export function joinIn<A, E>(
  scope: Scope.Scope,
  effect: Effect.Effect<A, E>,
  options?: { readonly signal?: AbortSignal },
): Promise<A> {
  return Effect.runPromiseWith(readerServices)(
    Fiber.join(forkIn(scope, effect, options)),
  );
}

/** Resolves when `work` settles, and after `limit` at the latest. */
export function settledWithin(
  work: PromiseLike<unknown>,
  limit: Duration.Input,
): Promise<void> {
  return Effect.runPromiseWith(readerServices)(
    Effect.promise(() => work).pipe(
      Effect.ignoreCause,
      Effect.timeoutOption(limit),
      Effect.asVoid,
    ),
  );
}

export function settleIn<A>(
  scope: Scope.Scope,
  effect: Effect.Effect<A>,
  options: { readonly interrupted: A; readonly signal?: AbortSignal },
): Promise<A> {
  const { interrupted, signal } = options;
  return Effect.runPromiseWith(readerServices)(
    answerInterrupt(
      Fiber.join(forkIn(scope, effect, { signal })),
      () => interrupted,
    ),
  );
}
