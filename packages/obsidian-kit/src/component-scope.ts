import { Effect, Exit, Scope } from "effect";
import type { Component } from "obsidian";

import { logAndContinue } from "@zotlit/plugin-kernel/effect-log.ts";

/** The caller can close the Scope first; the unload of the component closes it otherwise. */
export function componentScope(
  component: Pick<Component, "register">,
): Effect.Effect<Scope.Closeable> {
  return Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Effect.context<never>();
    const run = Effect.runPromiseWith(context);
    component.register(
      () =>
        void run(
          Scope.close(scope, Exit.void).pipe(
            logAndContinue("Could not close a scope", "scope"),
          ),
        ),
    );
    return scope;
  });
}
