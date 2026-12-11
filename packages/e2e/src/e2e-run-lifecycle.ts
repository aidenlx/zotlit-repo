import { afterAll, beforeAll, beforeEach } from "vitest";

import { RESOURCE_PACK_ID } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { pluginsOption } from "@zotlit/scripts/vault-plugins";

import { prepareRunWindow } from "./background-throttling.ts";
import {
  e2eVaultPath,
  runVaultScript,
  workspaceRoot,
} from "./e2e-run-fixture.ts";
import { availableLoopbackPort } from "./e2e-run-helpers.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import { pluginStartupMs } from "./startup-record.ts";
import {
  clearVault,
  installPlugins,
  installWithoutEnabling,
} from "./vault-script.ts";

let messages: typeof import("@zotlit/plugin-messages/messages.ts") | undefined;

export const run = {
  vaultId: "",
  get m(): typeof import("@zotlit/plugin-messages/messages.ts") {
    if (!messages) throw new Error("The e2e run has not started");
    return messages;
  },
  booksNotePath: "",
};

declare module "vitest" {
  interface TaskMeta {
    startupMs?: Record<string, number>;
  }
}

const RUN_PLUGINS = pluginsOption.default.split(",");

let firstLoadStartupMs: Record<string, number> | undefined;

let initPromise: Promise<void> | null = null;
let refCount = 0;

async function bootstrap(): Promise<void> {
  messages = await import("@zotlit/plugin-messages/messages.ts");
  await clearVault(runVaultScript, e2eVaultPath);
  const plugins = await installPlugins(
    workspaceRoot,
    e2eVaultPath,
    RUN_PLUGINS.join(","),
  );
  const pack = await installWithoutEnabling(
    workspaceRoot,
    e2eVaultPath,
    RESOURCE_PACK_ID,
  );
  const created = await runVaultScript(["open", e2eVaultPath, plugins, pack]);
  run.vaultId = created.stdout.trim().split("\n")[0]!.trim();
  await recordFirstLoad();
  await obRun(
    run.vaultId,
    async ({ app, page }) => {
      app.vault.setConfig("nativeMenus", false);
      await page.reader.setTakeover(false);
    },
    undefined,
  );
  await prepareRunWindow(run.vaultId);
  const serverPort = await availableLoopbackPort();
  await obRun(
    run.vaultId,
    async ({ zotlit }, { serverPort }) => {
      zotlit.services.bridge.runSync(
        zotlit.services.settings.update({
          "server.enabled": false,
          "server.port": serverPort,
        }),
      );
    },
    { serverPort },
  );
  await obRunUntil(
    run.vaultId,
    async ({ zotlit }, { serverPort }) => {
      return (
        !zotlit.services.bridge.runSync(
          zotlit.services.localServer.available,
        ) &&
        zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "server.port"
        ] === serverPort
      );
    },
    { serverPort },
    {
      what: "the local server to stop and the server port setting to match serverPort",
    },
  );
  await obRun(
    run.vaultId,
    async ({ zotlit }) => {
      zotlit.services.bridge.runSync(
        zotlit.services.settings.update({ "server.enabled": true }),
      );
    },
    undefined,
  );
  await obRunUntil(
    run.vaultId,
    async ({ zotlit }, { serverPort }) => {
      return (
        zotlit.services.bridge.runSync(zotlit.services.localServer.available) &&
        zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "server.port"
        ] === serverPort
      );
    },
    { serverPort },
    {
      what: "the local server to start and the server port setting to match serverPort",
    },
  );
}

async function recordFirstLoad(): Promise<void> {
  firstLoadStartupMs = pluginStartupMs(
    await cli([`vault=${run.vaultId}`, "dev:startup", "format=json"]),
    RUN_PLUGINS,
  );
}

async function teardown(): Promise<void> {
  try {
    await runVaultScript(["remove", e2eVaultPath, "--purge"]);
  } catch (error) {
    console.warn(
      `obsidian-vault remove --purge failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function registerEndToEndRunHooks(
  guard?: Parameters<typeof registerRunVaultGuard>[1],
): void {
  beforeAll(async () => {
    refCount++;
    if (!initPromise) initPromise = bootstrap();
    await initPromise;
  }, 180000);

  afterAll(async () => {
    refCount--;
    if (refCount === 0 && initPromise) {
      await teardown();
      initPromise = null;
    }
  }, 120000);

  beforeEach(({ task }) => {
    if (!firstLoadStartupMs) return;
    task.meta.startupMs = firstLoadStartupMs;
    firstLoadStartupMs = undefined;
  });

  registerRunVaultGuard(() => run.vaultId, guard);
}
