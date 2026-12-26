import type {
  PackName,
  PackRelease,
} from "#core/managed-binary/resource-pack.ts";
import { Effect, Fiber, Scope, SubscriptionRef } from "effect";
import type { App } from "obsidian";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { packRelease, PACKS } from "#core/managed-binary/resource-pack.ts";

export type PackInstallState = "idle" | "installing" | "installed" | "failed";

export interface PackInstall {
  readonly state: SubscriptionRef.SubscriptionRef<PackInstallState>;
  /** Installs a release of the pack, by default the one that this build works with, or joins the install that runs. Obsidian shows the reason of a failure. */
  readonly run: (version?: string) => Effect.Effect<boolean>;
}

export const makePackInstall = Effect.fnUntraced(function* (
  pack: PackName,
  plugins: Pick<App["plugins"], "installPlugin">,
) {
  const scope = yield* Scope.Scope;
  const state = yield* SubscriptionRef.make<PackInstallState>("idle");
  let running: Fiber.Fiber<boolean> | null = null;
  const { id, name } = PACKS[pack];
  const download = ({ repo, version }: Pick<PackRelease, "repo" | "version">) =>
    SubscriptionRef.set(state, "installing").pipe(
      Effect.andThen(
        Effect.tryPromise({
          try: () =>
            plugins.installPlugin(repo, version, { id, name, version }),
          catch: (cause) => ({ cause }),
        }),
      ),
      Effect.catch(({ cause: error }) =>
        Effect.logWarning("Obsidian could not install the pack").pipe(
          Effect.annotateLogs({ pack, repo, version, error }),
          withLogCategory("managed-binary"),
          Effect.as(false),
        ),
      ),
      Effect.tap((installed) =>
        SubscriptionRef.set(state, installed ? "installed" : "failed"),
      ),
      Effect.ensuring(Effect.sync(() => (running = null))),
    );
  return {
    state,
    run: Effect.fn("PackInstall.run")(function* (version?: string) {
      const release = packRelease(pack);
      running ??= yield* Effect.forkIn(
        download({ ...release, version: version ?? release.version }),
        scope,
        { startImmediately: true },
      );
      return yield* Fiber.join(running);
    }),
  } satisfies PackInstall;
});
