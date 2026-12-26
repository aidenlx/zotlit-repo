import { Effect } from "effect";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  enableStartupLogging,
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { registerFileMenu } from "@zotlit/plugin-services/obsidian/file-menu.ts";

import type { HostDeclaration, LinkActionsCheck } from "./compose.ts";
import type { StartShell } from "./entry.ts";
import type { Feature, LinkActionsOf } from "./feature.ts";
import { logLateRelease } from "./late-release.ts";
import { gatedHost } from "./pack-gate-host.ts";
import { PackGate, requiredPackProblem } from "./pack-gate.ts";
import { createShellRuntime, runFeatureHooks } from "./runtime.ts";
import { reportStartupFailure } from "./startup-notice.ts";

export function shellStart<
  const F extends readonly Feature[],
  const L extends readonly string[] = never,
>(
  host: HostDeclaration<F>,
  options?: {
    readonly linkActions?: L;
  } & ([L] extends [never]
    ? unknown
    : LinkActionsCheck<LinkActionsOf<F>, L[number]>),
): StartShell {
  return async (plugin) => {
    if (__DEV__) enableStartupLogging();

    await using stack = new AsyncDisposableStack();

    const lateRelease = await plugin.waitForPreviousAndHoldRelease(stack);
    if (plugin.unloaded) return undefined;

    const packProblem = requiredPackProblem(plugin.app, host.requiredPack);
    const composed: HostDeclaration<readonly Feature[]> = packProblem
      ? gatedHost(host)
      : host;
    const { services, context } = await createShellRuntime(plugin, stack, {
      host: composed,
      packProblem,
    }).catch((error: unknown) => reportStartupFailure(error, plugin.manifest));
    // The production logger has its sinks only after the graph is built.
    if (lateRelease) logLateRelease(plugin.manifest.id);

    if (plugin.unloaded) return undefined;

    const menus = runFeatureHooks(composed, context);
    registerFileMenu(plugin, menus.fileMenu, menus.folderMenu);
    if (packProblem) {
      const { showPrompt } = context.read(PackGate);
      for (const action of options?.linkActions ?? [])
        plugin.registerObsidianProtocolHandler(action, () =>
          context.bridge.runSync(showPrompt),
        );
    }

    const owned = stack.move();
    return {
      services,
      runCli: (handler, params) => services.runCli(handler(cliInput(params))),
      unload: () => {
        // Starts the last settings write now, so that a rapid re-enable reads it. A
        // write that a view makes during its later cleanup uses the same handoff.
        services.bridge.runSync(services.settings.release);

        void owned.disposeAsync().catch((error: unknown) => {
          Effect.runSyncWith(logServices)(
            Effect.logError("Could not clean up the plugin's resources").pipe(
              Effect.annotateLogs({ error }),
              withLogCategory("plugin-lifecycle"),
            ),
          );
          new BaseNotice(
            `Failed to clean up ${plugin.manifest.name} resources`,
          );
        });
      },
    };
  };
}
