import { prepareRunWindow } from "./background-throttling.ts";
import { cli, obRun, obRunUntil, waitFor } from "./obsidian-cli.ts";

function runAppReload(vaultId: string): Promise<boolean> {
  return obRun(vaultId, ({ app }) => {
    setTimeout(() => app.commands.executeCommandById("app:reload"));
    return true;
  });
}

export function restartApp(vaultId: string): Promise<boolean> {
  return obRun(vaultId, () => {
    const { app } = require("@electron/remote") as {
      app: { relaunch(): void; quit(): void };
    };
    setTimeout(() => {
      app.relaunch();
      app.quit();
    });
    return true;
  });
}

export async function reloadWindow(
  vaultId: string,
  reload: (vaultId: string) => Promise<boolean> = runAppReload,
  { flushSettings = true }: { flushSettings?: boolean } = {},
): Promise<void> {
  const plugins = await obRun(
    vaultId,
    async ({ app, zotlit }, { flushSettings }) => {
      if (flushSettings && app.plugins.plugins.zotlit)
        await zotlit.services.bridge.runPromise(zotlit.services.settings.flush);
      await app.workspace.requestSaveLayout.run();
      return JSON.parse(
        await app.vault.adapter.read(
          `${app.vault.configDir}/community-plugins.json`,
        ),
      ) as string[];
    },
    { flushSettings },
  );
  await obRun(vaultId, ({ page }) => {
    window.__ztRestoreBackgroundThrottling?.();
    page.scratch.windowBeforeReload = true;
  });
  const scheduled = await reload(vaultId);
  if (!scheduled) {
    throw new Error(
      `could not reload the window of ${vaultId}: ${String(scheduled)}`,
    );
  }
  await obRunUntil(
    vaultId,
    ({ app, page }, { plugins }) => ({
      oldWindow: page.scratch.windowBeforeReload === true,
      layoutReady: app.workspace.layoutReady,
      communityPlugins:
        localStorage.getItem(`enable-plugin-${app.appId}`) === "true",
      enabled: plugins.filter((id) => app.plugins.enabledPlugins.has(id)),
      plugins: Object.fromEntries(
        plugins.map((id) => {
          const plugin = app.plugins.plugins[id] as
            | (import("obsidian").Plugin & {
                _loaded: boolean;
                services?: unknown;
              })
            | undefined;
          const state = !plugin
            ? "missing"
            : plugin._loaded !== true
              ? "loading"
              : "services" in plugin && !plugin.services
                ? "no services"
                : "loaded";
          return [id, state];
        }),
      ),
    }),
    { plugins },
    {
      ready: (state) =>
        !state.oldWindow &&
        state.layoutReady &&
        Object.values(state.plugins).every((plugin) => plugin === "loaded"),
      what: `the window of ${vaultId} did not come back with ${plugins.join(", ")} loaded`,
      tries: 120,
    },
  );
  const commands = await waitFor(async () => {
    const state = await cli([`vault=${vaultId}`, "plugins:restrict"]).catch(
      () => "",
    );
    return state === "on" || state === "off";
  });
  if (!commands) {
    throw new Error(`the window of ${vaultId} never registered its commands`);
  }
  await prepareRunWindow(vaultId);
}
