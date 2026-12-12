import { Effect, Semaphore } from "effect";

import { ObsidianViewFailed } from "#obsidian/editor/errors.ts";

export class WorkbenchLifecycle {
  readonly #closing = Promise.withResolvers<void>();
  readonly #saveLock = Semaphore.makeUnsafe(1);

  save(write: () => Promise<void>): Effect.Effect<void, ObsidianViewFailed> {
    return this.#saveLock.withPermit(
      Effect.uninterruptible(
        Effect.tryPromise({
          try: () => write(),
          catch: (cause) => ObsidianViewFailed.make({ cause }),
        }),
      ),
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
