import type { Cause } from "effect";
import { Effect, Semaphore } from "effect";

export class WorkbenchLifecycle {
  readonly #closing = Promise.withResolvers<void>();
  readonly #saveLock = Semaphore.makeUnsafe(1);

  save(write: () => Promise<void>): Effect.Effect<void, Cause.UnknownError> {
    return this.#saveLock.withPermit(
      Effect.uninterruptible(Effect.tryPromise(() => write())),
    );
  }

  get closing(): Promise<void> {
    return this.#closing.promise;
  }

  async close(
    nativeClose: () => Promise<void>,
    shutdown: () => PromiseLike<void>,
  ): Promise<void> {
    try {
      await nativeClose();
    } finally {
      const stopped = shutdown();
      this.#closing.resolve();
      await stopped;
    }
  }
}
