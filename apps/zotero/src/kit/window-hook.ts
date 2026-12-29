import { Effect, Exit, Scope } from "effect";

/** Runs inside Zotero's window callbacks, so it and its finalizers must not suspend. */
export type ScopedUse<T> = (
  target: T,
) => Effect.Effect<void, never, Scope.Scope>;

interface Watcher<T> {
  opened(target: T): void;
  closed(target: T): void;
}

export class WindowHook<T extends object> {
  readonly #watchers = new Set<Watcher<T>>();

  opened(target: T): void {
    for (const watcher of this.#watchers) watcher.opened(target);
  }

  closed(target: T): void {
    for (const watcher of this.#watchers) watcher.closed(target);
  }

  each(
    open: () => readonly T[],
    use: ScopedUse<T>,
  ): Effect.Effect<void, never, Scope.Scope> {
    return Effect.gen({ self: this }, function* () {
      const parent = yield* Effect.scope;
      const context = yield* Effect.context<never>();
      const runSync = Effect.runSyncWith(context);
      const scopes = new Map<T, Scope.Closeable>();
      const watcher: Watcher<T> = {
        opened(target) {
          if (scopes.has(target)) return;
          const scope = Scope.forkUnsafe(parent);
          scopes.set(target, scope);
          runSync(Scope.provide(use(target), scope));
        },
        closed(target) {
          const scope = scopes.get(target);
          scopes.delete(target);
          if (scope) runSync(Scope.close(scope, Exit.void));
        },
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          for (const target of open()) watcher.opened(target);
          this.#watchers.add(watcher);
        }),
        () => Effect.sync(() => this.#watchers.delete(watcher)),
      );
    });
  }
}
