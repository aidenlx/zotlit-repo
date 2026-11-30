import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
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

export interface LatestSlot {
  readonly join: <A>(
    scope: Scope.Scope,
    effect: Effect.Effect<A>,
    answers: { readonly superseded: A; readonly closed: A },
  ) => Effect.Effect<A>;
  readonly supersede: () => void;
  readonly release: () => void;
}

export function latestSlot(): LatestSlot {
  let current: (() => void) | null = null;
  const supersede = () => current?.();
  return {
    join: (scope, effect, answers) => {
      supersede();
      let superseded = false;
      let started: Fiber.Fiber<unknown> | null = null;
      current = () => {
        superseded = true;
        started?.interruptUnsafe();
      };
      const fiber = forkIn(scope, effect);
      started = fiber;
      return Fiber.join(fiber).pipe(
        Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
          Effect.sync(() => (superseded ? answers.superseded : answers.closed)),
        ),
      );
    },
    supersede,
    release: () => {
      current = null;
    },
  };
}

export function settleIn<A>(
  scope: Scope.Scope,
  effect: Effect.Effect<A>,
  interrupted: A,
): Promise<A> {
  return Effect.runPromiseWith(readerServices)(
    Fiber.join(forkIn(scope, effect)).pipe(
      Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
        Effect.succeed(interrupted),
      ),
    ),
  );
}
