import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { beforeAll } from "vitest";

import { OBSIDIAN_PACKAGE } from "@zotlit/scripts/android-emulator";

import {
  adb,
  inObsidian,
  reverse,
  savedLogcat,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const root = resolve(import.meta.dirname, "../../../..");
const pluginDirs: Record<string, string> = {
  zotlit: join(root, "apps/obsidian/dist-dev"),
  "zotlit-reader": join(root, "apps/reader/dist-dev"),
};
const packDirs: Record<string, string> = {
  "zotlit-resources": join(root, "apps/resources/dist-dev"),
  "zotlit-reader-pack": join(root, "apps/reader-pack/dist-dev"),
};
const servedDirs: Record<string, string> = {
  ...pluginDirs,
  ...packDirs,
};

async function servePlugin() {
  const server = createServer((request, response) => {
    const [, id = "", name = ""] = new URL(
      request.url ?? "/",
      "http://host",
    ).pathname.split("/");
    response.setHeader("Access-Control-Allow-Origin", "*");
    const dir = Object.hasOwn(servedDirs, id) ? servedDirs[id] : undefined;
    if (!dir || !["main.js", "manifest.json", "styles.css"].includes(name)) {
      response.writeHead(404).end();
      return;
    }
    readFile(join(dir, name)).then(
      (body) => response.writeHead(200).end(body),
      () => response.writeHead(500).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

async function installPack(origin: string, id: string) {
  await inObsidian(
    async ({ app }, { origin, dir }) => {
      await app.vault.adapter.mkdir(dir);
      for (const name of ["manifest.json", "main.js"]) {
        const answer = await fetch(`${origin}/${name}`);
        if (!answer.ok) throw new Error(`${dir}/${name}: ${answer.status}`);
        await app.vault.adapter.writeBinary(
          `${dir}/${name}`,
          await answer.arrayBuffer(),
        );
      }
    },
    { origin: `${origin}/${id}`, dir: `.obsidian/plugins/${id}` },
    300_000,
  );
}

async function openNewVault() {
  await adb(["shell", "wm", "size", "reset"]);
  await adb(["shell", "cmd", "connectivity", "airplane-mode", "disable"]);
  await adb(["shell", "pm", "clear", OBSIDIAN_PACKAGE]);
  await adb([
    "shell",
    "am",
    "start",
    "-n",
    `${OBSIDIAN_PACKAGE}/.MainActivity`,
  ]);
  await waitForDevice(
    () =>
      inObsidian(
        () =>
          Array.from(document.querySelectorAll("button")).some(
            (button) => button.textContent.trim() === "Create a vault",
          ),
        undefined,
      ),
    {
      ready: (shown) => shown,
      what: "Obsidian to show its onboarding",
      timeoutMs: 60_000,
    },
  );
  await inObsidian(
    async (_context, { vaultName }) => {
      const shown = async (label: string) => {
        for (let attempt = 0; attempt < 40; attempt++) {
          const element = Array.from(
            document.querySelectorAll<HTMLElement>("button, div"),
          ).findLast(
            (candidate) =>
              candidate.textContent.trim() === label &&
              candidate.offsetParent !== null,
          );
          if (element) return element;
          await new Promise((wait) => setTimeout(wait, 250));
        }
        throw new Error(`The onboarding shows no "${label}"`);
      };
      (await shown("Create a vault")).click();
      (await shown("Continue without sync")).click();
      let input = document.querySelector<HTMLInputElement>("input[type=text]");
      for (let attempt = 0; !input && attempt < 40; attempt++) {
        await new Promise((wait) => setTimeout(wait, 250));
        input = document.querySelector<HTMLInputElement>("input[type=text]");
      }
      if (!input) throw new Error("The onboarding shows no vault name field");
      input.value = vaultName;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      (await shown("App storage")).click();
      (await shown("Create a vault")).click();
    },
    { vaultName: "ZotLit E2E" },
  );
  await waitForDevice(
    () =>
      inObsidian(
        ({ app }) => ({
          name: app.vault.getName(),
          ready: app.workspace.layoutReady,
        }),
        undefined,
      ),
    {
      ready: ({ name, ready }) => name === "ZotLit E2E" && ready,
      what: "Obsidian to open the new vault and finish its start-up",
    },
  );
}

async function installPlugins(origin: string) {
  for (const id of Object.keys(packDirs)) await installPack(origin, id);
  await inObsidian(
    async ({ app }, { origin, ids }) => {
      for (const id of ids) {
        const dir = `.obsidian/plugins/${id}`;
        await app.vault.adapter.mkdir(dir);
        for (const name of ["main.js", "manifest.json", "styles.css"]) {
          const answer = await fetch(`${origin}/${id}/${name}`);
          if (!answer.ok) throw new Error(`${id}/${name}: ${answer.status}`);
          await app.vault.adapter.writeBinary(
            `${dir}/${name}`,
            await answer.arrayBuffer(),
          );
        }
      }
      const plugins = app.plugins as typeof app.plugins & {
        setEnable(enabled: boolean): Promise<void>;
        enablePluginAndSave(id: string): Promise<void>;
      };
      await plugins.loadManifests();
      await plugins.setEnable(true);
      for (const id of ids) await plugins.enablePluginAndSave(id);
    },
    { origin, ids: Object.keys(pluginDirs) },
  );
  await waitForDevice(
    () =>
      inObsidian(
        ({ app }, { ids }) =>
          ids.every(
            (id) =>
              (
                app.plugins.plugins as Record<
                  string,
                  { _loaded?: boolean } | undefined
                >
              )[id]?._loaded === true,
          ),
        { ids: Object.keys(pluginDirs) },
      ),
    {
      ready: (loaded) => loaded,
      what: "ZotLit and ZotLit Reader to finish loading",
    },
  );
}

beforeAll(async () => {
  const server = await servePlugin();
  try {
    await openNewVault();
    const { port } = server.address() as AddressInfo;
    for (const reversed of [8898, 8897, port]) await reverse(reversed);
    await installPlugins(`http://127.0.0.1:${port}`);
  } catch (error) {
    await writeFile(
      join(e2eResultsDir(), "logcat.txt"),
      await savedLogcat().catch(() => ""),
    );
    throw error;
  } finally {
    server.close();
  }
});
