import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  OLD_BINARY_IDS,
  OLD_STORE_CLEANUP_KEY,
  OLD_STORE_ROOT,
  oldDeclinedKey,
} from "@zotlit/plugin-services/core/managed-binary/old-store.ts";
import {
  PACKS,
  RESOURCE_PACK_ID,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { PackName } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { OldStoreCleanupOutcome } from "@zotlit/plugin-services/obsidian/managed-binary/old-store-cleanup.ts";
import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import type { PublishedPlugin } from "@zotlit/scripts/shell/plugins";
import { PUBLISHED_PLUGINS } from "@zotlit/scripts/shell/plugins";
import { dataSize } from "@zotlit/shared/storage-usage";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { turnZotlitOff } from "./zotlit-restart.ts";

export const PACK_PLUGINS = Object.values(PACKS)
  .map(({ id }) => id)
  .join(",");

const PUBLISHED = {
  core: PUBLISHED_PLUGINS.resources,
  reader: PUBLISHED_PLUGINS["reader-pack"],
  pandoc: PUBLISHED_PLUGINS.pandoc,
} satisfies Record<PackName, PublishedPlugin>;

export function packSize(pack: PackName): string {
  const { app } = PUBLISHED[pack];
  const { mainBytes } = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../..", app, "package.json"),
      "utf8",
    ),
  ) as { readonly mainBytes: number };
  return dataSize(mainBytes);
}

export async function standInPackInstall(
  vaultId: string,
  pack: PackName,
): Promise<AsyncDisposable> {
  const { id, name } = PACKS[pack];
  await obRun(
    vaultId,
    async ({ app, page }, { id }) => {
      const { plugins, vault } = app;
      const { adapter } = vault;
      const dir = plugins.manifests[id]!.dir!;
      const files: [path: string, bytes: ArrayBuffer][] = [];
      for (const file of ["main.js", "manifest.json"])
        files.push([
          `${dir}/${file}`,
          await adapter.readBinary(`${dir}/${file}`),
        ]);
      page.scratch.zotlitE2EPackInstall = { fails: false };
      plugins.installPlugin = async (_repo, _version, wanted) => {
        if (wanted.id !== id)
          throw new Error(`No stand-in for a download of ${wanted.id}`);
        if (page.scratch.zotlitE2EPackInstall?.fails) return false;
        if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
        for (const [path, bytes] of files)
          await adapter.writeBinary(path, bytes.slice(0));
        await plugins.loadManifest(dir);
        plugins.didChange();
        return true;
      };
    },
    { id },
    { timeoutMs: 60_000 },
  );
  return {
    [Symbol.asyncDispose]: async () => {
      const besideZotlit = await obRun(
        vaultId,
        async ({ app, page }, { id, name }) => {
          app.setting.close();
          delete page.scratch.zotlitE2EPackInstall;
          await app.plugins.installPlugin("", "", { id, name, version: "" });
          Reflect.deleteProperty(app.plugins, "installPlugin");
          return "zotlit" in app.plugins.manifests;
        },
        { id, name },
        { timeoutMs: 60_000 },
      );
      if (besideZotlit) await zotlitFeaturesRun(vaultId, true);
    },
  };
}

export async function failPackInstalls(
  vaultId: string,
  fails: boolean,
): Promise<void> {
  await obRun(
    vaultId,
    ({ page }, { fails }) => {
      page.scratch.zotlitE2EPackInstall = { fails };
    },
    { fails },
  );
}

export async function uninstallPack(
  vaultId: string,
  pack: PackName,
): Promise<void> {
  await obRun(
    vaultId,
    ({ app }, { id }) => app.plugins.uninstallPlugin(id),
    { id: PACKS[pack].id },
    { timeoutMs: 60_000 },
  );
}

export async function setPackVersion(
  vaultId: string,
  version: string,
): Promise<void> {
  await obRun(
    vaultId,
    async ({ app, page }, { id, version }) => {
      const { plugins, vault } = app;
      const dir = plugins.manifests[id]!.dir!;
      const path = `${dir}/manifest.json`;
      const manifest = page.json<object>(await vault.adapter.read(path));
      await vault.adapter.write(path, JSON.stringify({ ...manifest, version }));
      await plugins.loadManifest(dir);
      plugins.didChange();
    },
    { id: RESOURCE_PACK_ID, version },
  );
}

export async function damagePack(
  vaultId: string,
  entryName: string,
): Promise<void> {
  const head = await obRun(
    vaultId,
    async ({ app }, { id, bytes }) => {
      const { dir } = app.plugins.manifests[id]!;
      const file = await app.vault.adapter.readBinary(`${dir!}/main.js`);
      return new TextDecoder().decode(new Uint8Array(file, 0, bytes));
    },
    { id: RESOURCE_PACK_ID, bytes: PACK_INDEX_BYTES },
    { timeoutMs: 60_000 },
  );
  const entry = parseIndex(new TextEncoder().encode(head))?.entries.find(
    ({ name }) => name === entryName,
  );
  if (!entry) throw new Error(`The installed pack has no entry ${entryName}`);
  await obRun(
    vaultId,
    async ({ app }, { id, at }) => {
      const path = `${app.plugins.manifests[id]!.dir!}/main.js`;
      const file = new Uint8Array(await app.vault.adapter.readBinary(path));
      file[at] = file[at] === 0x41 ? 0x42 : 0x41;
      await app.vault.adapter.writeBinary(path, file.buffer);
    },
    { id: RESOURCE_PACK_ID, at: entry.offset + Math.floor(entry.length / 2) },
    { timeoutMs: 60_000 },
  );
}

export async function zotlitFeaturesRun(
  vaultId: string,
  expected: boolean,
): Promise<void> {
  await obRunUntil(
    vaultId,
    ({ app }) => "zotlit:insert-citation" in app.commands.commands,
    undefined,
    {
      ready: (value) => value === expected,
      what: `the commands of ZotLit to be ${expected ? "there" : "gone"}`,
      tries: 120,
    },
  );
}

export async function pressPackNotice(
  vaultId: string,
  { text, button }: { text: string; button: string },
): Promise<void> {
  await obRunUntil(
    vaultId,
    ({ page }, { text, button }) => {
      const notices = [
        ...document.querySelectorAll<HTMLElement>(
          '.notice:has([role="button"])',
        ),
      ];
      const notice = notices.find((el) => el.textContent.includes(text));
      const action = [
        ...(notice?.querySelectorAll<HTMLElement>('[role="button"]') ?? []),
      ].find((el) => el.textContent.trim() === button);
      if (action) page.press(action, button);
      return {
        pressed: action !== undefined,
        shown: notices.map((el) => el.textContent),
      };
    },
    { text, button },
    {
      ready: ({ pressed }) => pressed,
      what: `the notice with the button ${button} and the text ${text}`,
    },
  );
}

export async function settingRowShows(
  vaultId: string,
  {
    rowName,
    expected,
    what,
  }: { rowName: string; expected: string; what: string },
): Promise<void> {
  await obRunUntil(
    vaultId,
    async ({ page }, { rowName }) => {
      return (
        page.settingRow(rowName)?.querySelector("[role=status]")?.textContent ??
        ""
      );
    },
    { rowName },
    { ready: (value) => value === expected, what },
  );
}

export async function pressSettingRowAction(
  vaultId: string,
  { rowName, actionLabel }: { rowName: string; actionLabel: string },
): Promise<{ buttons: number; opened: string[] }> {
  return await obRun(
    vaultId,
    async ({ page }, { rowName, actionLabel }) => {
      const buttonsOf = () =>
        Array.from(page.settingRow(rowName)?.querySelectorAll("button") ?? []);
      const action = await page.until(
        `the action of the row ${rowName}, shown`,
        () =>
          buttonsOf().find(
            (el) => el.textContent === actionLabel && el.checkVisibility(),
          ) ?? null,
        10_000,
      );
      const buttons = buttonsOf();
      const native = window.open;
      const opened: string[] = [];
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
      try {
        page.press(action, `the action of the row ${rowName}`);
      } finally {
        window.open = native;
      }
      return { buttons: buttons.length, opened };
    },
    { rowName, actionLabel },
  );
}

const OLD_DEVICE_DATA = {
  root: OLD_STORE_ROOT,
  folders: OLD_BINARY_IDS,
  keys: OLD_BINARY_IDS.map(oldDeclinedKey),
  cleanupKey: OLD_STORE_CLEANUP_KEY,
};

export async function seedDownloadedBinaries(vaultId: string): Promise<void> {
  await obRun(
    vaultId,
    async ({ app }, { root, folders, keys }) => {
      const store = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle(root, { create: true });
      for (const folder of folders) {
        const file = await (
          await store.getDirectoryHandle(folder, { create: true })
        ).getFileHandle("e2e.wasm", { create: true });
        const writable = await file.createWritable();
        await writable.write(new Uint8Array([0, 97, 115, 109]));
        await writable.close();
      }
      for (const key of keys) app.saveLocalStorage(key, true);
    },
    OLD_DEVICE_DATA,
  );
}

export interface DownloadedBinaries {
  folders: string[] | null;
  dismissed: string[];
  cleaned: boolean;
}

export async function downloadedBinaries(
  vaultId: string,
): Promise<DownloadedBinaries> {
  return await obRun(
    vaultId,
    async ({ app }, { root, keys, cleanupKey }) => {
      let folders: string[] | null = null;
      try {
        const store = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle(root);
        folders = [];
        for await (const name of store.keys()) folders.push(name);
        folders.sort();
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "NotFoundError"))
          throw error;
      }
      return {
        folders,
        dismissed: keys.filter((key) => app.loadLocalStorage(key) !== null),
        cleaned: app.loadLocalStorage(cleanupKey) === true,
      };
    },
    OLD_DEVICE_DATA,
  );
}

export async function removeDownloadedBinaries(vaultId: string): Promise<void> {
  await obRun(
    vaultId,
    async ({ app }, { root, folders, keys, cleanupKey }) => {
      const unlessGone = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          if (!(
            error instanceof DOMException && error.name === "NotFoundError"
          ))
            throw error;
        }
      };
      const origin = await navigator.storage.getDirectory();
      await unlessGone(async () => {
        const store = await origin.getDirectoryHandle(root);
        for (const folder of folders)
          await unlessGone(() =>
            store.removeEntry(folder, { recursive: true }),
          );
        for await (const _ of store.keys()) return;
        await origin.removeEntry(root);
      });
      for (const key of keys) app.saveLocalStorage(key, null);
      app.saveLocalStorage(cleanupKey, true);
    },
    OLD_DEVICE_DATA,
  );
}

export async function restartZotlit(
  vaultId: string,
  { asUpdated }: { asUpdated: boolean },
): Promise<OldStoreCleanupOutcome> {
  await turnZotlitOff(vaultId);
  return await obRun(
    vaultId,
    async ({ app, zotlit }, { cleanupKey, asUpdated }) => {
      if (asUpdated) app.saveLocalStorage(cleanupKey, null);
      await app.plugins.enablePlugin("zotlit");
      const s = zotlit.services;
      return await s.bridge.runPromise(s.oldStoreCleanup.outcome);
    },
    { ...OLD_DEVICE_DATA, asUpdated },
    { timeoutMs: 120_000 },
  );
}
