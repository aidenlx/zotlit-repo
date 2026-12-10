import type { Exit } from "effect";
import { Effect, Fiber } from "effect";

/**
 * Waits for a privately forked fiber. When the owner stops, it interrupts the
 * child and waits for its end. Fork inside an uninterruptible mask and pass its
 * `restore`, so that no cancellation falls between the fork and the wait.
 */
export function awaitOwned<A, E>(
  fiber: Fiber.Fiber<A, E>,
  restore: (
    self: Effect.Effect<Exit.Exit<A, E>>,
  ) => Effect.Effect<Exit.Exit<A, E>> = (self) => self,
): Effect.Effect<Exit.Exit<A, E>> {
  return restore(Fiber.await(fiber)).pipe(
    Effect.onInterrupt(() => Fiber.interrupt(fiber)),
  );
}
