import type { Instance } from "#startup-instance";
import { cp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { CdpSession } from "@zotlit/scripts/obsidian-cdp";

import { clockBootstrap } from "./clock.ts";
import type { Page } from "./driver.ts";
import {
  CLOCK,
  DIRS,
  ENABLED_PLUGINS,
  OBSIDIAN_DIRS,
  OFFLINE_ZOTERO_PORT,
  PLUGIN_FILES,
  PLUGIN_IDS,
  VAULT_ID,
  WINDOW,
} from "./paths.ts";

import { cdpEval, instanceLayout, launchInstance } from "#startup-instance";

export interface Running extends AsyncDisposable, Page {
  readonly instance: Instance;
  readonly runDir: string;
}

const CLOCK_MS = Temporal.Instant.from(CLOCK).epochMilliseconds;
const FILE_TIME = (CLOCK_MS - 3_600_000) / 1000;

async function touchTree(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await touchTree(path);
    await utimes(path, FILE_TIME, FILE_TIME);
  }
}

async function until(
  check: () => Promise<boolean>,
  what: string,
  tries: number,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await check().catch(() => false)) return;
    await delay(100);
  }
  throw new Error(`${what} never happened`);
}

async function settleLoad(
  ev: <T>(expression: string) => Promise<T>,
): Promise<void> {
  const read = () =>
    ev<number>(
      "app.workspace.layoutReady && app.plugins.plugins.zotlit?.services ? performance.timeOrigin : 0",
    ).catch(() => 0);
  let last = await read();
  for (let i = 0; i < 40; i++) {
    await delay(1500);
    const now = await read();
    if (now !== 0 && now === last) return;
    last = now;
  }
  throw new Error("the window kept reloading after the start-up");
}

export async function startInstance(options: {
  bundleDir: string;
  name: string;
  log: (message: string) => void;
}): Promise<Running> {
  const runDir = join(OBSIDIAN_DIRS.runs, options.name);
  await rm(runDir, { recursive: true, force: true });
  const layout = instanceLayout(runDir, VAULT_ID);
  await mkdir(runDir, { recursive: true });
  await cp(join(DIRS.fixture, "zt-fixture-vault"), layout.vaultPath, {
    recursive: true,
  });
  const plugins = join(layout.vaultPath, ".obsidian", "plugins");
  for (const id of PLUGIN_IDS)
    for (const name of PLUGIN_FILES)
      await cp(
        join(options.bundleDir, id, name),
        join(plugins, id, name),
      ).catch(() => undefined);
  await rm(join(plugins, "hot-reload"), { recursive: true, force: true });
  await writeFile(
    join(layout.vaultPath, ".obsidian", "community-plugins.json"),
    JSON.stringify(ENABLED_PLUGINS),
  );
  await touchTree(layout.vaultPath);

  const offline = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    offline.once("error", (error) =>
      reject(
        new Error(
          `port ${OFFLINE_ZOTERO_PORT} is busy, so the offline Zotero stand-in cannot listen: ${error.message}`,
        ),
      ),
    );
    offline.listen(OFFLINE_ZOTERO_PORT, "127.0.0.1", resolve);
  });

  const instance = await launchInstance(layout, {
    devtools: true,
    log: options.log,
  });
  const session: CdpSession = await instance.devtools();
  const ev = <T>(expression: string) => cdpEval<T>(session, expression);
  await until(
    () => ev<boolean>("!!window.app?.workspace?.layoutReady"),
    "the first layout-ready",
    600,
  );
  const paths = {
    profileDir: join(DIRS.fixture, "zotero-profile"),
    dataDir: join(DIRS.fixture, "zotero-data"),
  };
  await ev(`(() => {
    app.saveLocalStorage("zotlit-zotero-paths", ${JSON.stringify(paths)});
    localStorage.setItem("enable-plugin-" + app.appId, "true");
    localStorage.setItem("language", "en");
    return true;
  })()`);
  await session.send("Page.enable", {});
  await session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: clockBootstrap(CLOCK_MS),
  });
  await session.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  await session.send("Page.reload", { ignoreCache: true });
  await delay(1500);
  await until(
    () => ev<boolean>("!!window.app?.workspace?.layoutReady"),
    "layout-ready after the reload",
    600,
  );
  await until(
    () => ev<boolean>("!!app.plugins.plugins.zotlit?.services"),
    "the ZotLit start-up",
    300,
  );
  await settleLoad(ev);
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: WINDOW.width,
    height: WINDOW.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return {
    instance,
    session,
    runDir,
    ev,
    async [Symbol.asyncDispose]() {
      session[Symbol.dispose]();
      await instance.quit();
      await new Promise<void>((resolve) => offline.close(() => resolve()));
    },
  };
}
