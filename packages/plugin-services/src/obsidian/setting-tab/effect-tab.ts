import type { PluginSettings } from "#obsidian/settings/service.ts";
import type { FileSystem } from "effect";
import { Cause, Context, Effect, Fiber, Scope, Stream } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type {
  DeferredLoad,
  DeferredOutcome,
} from "@zotlit/plugin-kernel/graph-built.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";

// oxlint-disable-next-line typescript/no-empty-object-type -- each row's owner fills it by declaration merging
export interface SettingTabServiceRegistry {}

export type SettingTabEnv =
  | SettingTab
  | Notifier
  | PluginSettings
  | PluginHost
  | Vault
  | Workspace
  | FileManager
  | FileSystem.FileSystem
  | SettingTabServiceRegistry[keyof SettingTabServiceRegistry];

type LoadsAfterStart<I> = I extends {
  readonly Service: DeferredLoad<unknown, unknown>;
}
  ? I
  : never;

/**
 * The services that a row can read at once. A service that loads its value
 * after the start is not one of them: `outcome` reads its state.
 */
export type SettingTabSyncEnv = Exclude<
  SettingTabEnv,
  LoadsAfterStart<SettingTabEnv>
>;

export interface SettingTabShape {
  sync<A, E>(effect: Effect.Effect<A, E, SettingTabSyncEnv>): A;
  /**
   * The state of the value that a service loads after the start. The tab draws
   * its rows again when that state changes.
   */
  outcome<I extends SettingTabEnv, A, E>(
    service: Context.Key<I, DeferredLoad<A, E>>,
  ): DeferredOutcome<A, E>;
  run<A, E>(
    effect: Effect.Effect<A, E, SettingTabEnv>,
    label?: string,
  ): Promise<void>;
  mount<E>(
    effect: Effect.Effect<unknown, E, SettingTabEnv | Scope.Scope>,
  ): () => void;
  readonly update: Effect.Effect<void>;
}

export class SettingTab extends Context.Service<SettingTab, SettingTabShape>()(
  "zotlit/setting-tab/SettingTab",
) {}

export const makeSettingTab = Effect.fn("makeSettingTab")(function* (
  update: () => void,
  loadChanged: () => void = update,
) {
  const base = yield* Effect.context<
    Exclude<SettingTabEnv, SettingTab> | Scope.Scope
  >();
  const notifier = Context.get(base, Notifier);
  const onFiberStart = Fiber.runIn(Context.get(base, Scope.Scope));
  const followed = new Set<string>();
  const service: SettingTabShape = {
    sync: (effect) => runSync(effect),
    outcome: (key) => {
      const load = runSync(key);
      if (!followed.has(key.key)) {
        followed.add(key.key);
        runSync(forkEach(Stream.drop(load.changes, 1), () => loadChanged()));
      }
      return runSync(load.outcome);
    },
    run: async (effect, label) => {
      await runPromiseExit(
        effect.pipe(
          recover(
            (cause) =>
              label === undefined
                ? Effect.logWarning("A setting action failed", cause)
                : Effect.logWarning(label, cause).pipe(
                    Effect.andThen(
                      notifier.show(
                        `${label}: ${formatErrorMessage(Cause.squash(cause))}`,
                      ),
                    ),
                  ),
            Effect.void,
          ),
          withLogCategory("setting-tab"),
        ),
        { onFiberStart },
      );
    },
    mount: (effect) => {
      const fiber = runFork(
        Effect.scoped(effect).pipe(
          recover(
            (cause) =>
              Effect.logWarning("A setting row stopped updating", cause),
            Effect.void,
          ),
          withLogCategory("setting-tab"),
        ),
        { onFiberStart },
      );
      return () => fiber.interruptUnsafe();
    },
    update: Effect.sync(update),
  };
  const context = Context.add(base, SettingTab, service);
  const runSync = Effect.runSyncWith(context);
  const runFork = Effect.runForkWith(context);
  const runPromiseExit = Effect.runPromiseExitWith(context);
  return service;
});

export const SettingTabPaints = Context.Reference<{
  readonly painted: () => void;
}>("zotlit/setting-tab/SettingTabPaints", {
  defaultValue: () => ({ painted: () => {} }),
});

export const paintEach = <A, E, R>(
  stream: Stream.Stream<A, E, R>,
  paint: (value: A) => void,
) =>
  Stream.runForEach(stream, (value) =>
    SettingTabPaints.useSync((paints) => {
      paint(value);
      paints.painted();
    }),
  );
