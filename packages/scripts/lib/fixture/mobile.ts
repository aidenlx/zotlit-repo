import { access, cp, rm, stat, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import type { FixturePlugin } from "./build.ts";
import { buildFixture } from "./build.ts";
import type { FixtureLayout } from "./layout.ts";

export const MOBILE_FIXTURE_ACCOUNT = {
  userID: 7_700_001,
  username: "fixture-reader",
} as const;
export const MOBILE_FIXTURE_KEY = "f17e00000000000000000001";

export async function loadMobileFixture(
  layout: FixtureLayout,
): Promise<FakeZoteroApi> {
  const exists = await stat(layout.databasePath).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
  if (!exists) await buildFixture(layout);
  const sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
  const api = new FakeZoteroApi(MOBILE_FIXTURE_ACCOUNT);
  try {
    api.loadLibraries(exportWebApiLibraries(sqlite, MOBILE_FIXTURE_ACCOUNT));
  } finally {
    sqlite.close();
  }
  api.addKey(MOBILE_FIXTURE_KEY, {
    user: { library: true, notes: true, files: true, write: false },
    groups: { all: { library: true, write: false } },
  });
  return api;
}

export function mobileFixtureVault(layout: FixtureLayout): string {
  return join(layout.root, "zt-mobile-fixture-vault");
}

async function prepareMobileVault(
  layout: FixtureLayout,
  bundles: readonly FixturePlugin[],
  address: string,
): Promise<void> {
  for (const { bundleDir } of bundles) {
    await access(join(bundleDir, "main.js"));
    await access(join(bundleDir, "manifest.json"));
  }
  const vault = mobileFixtureVault(layout);
  const sourcePlugins = join(layout.vaultDir, ".obsidian", "plugins");
  const config = join(vault, ".obsidian");
  const plugins = join(config, "plugins");
  await rm(vault, { recursive: true, force: true });
  await cp(layout.vaultDir, vault, {
    recursive: true,
    filter: (source) =>
      !source.startsWith(sourcePlugins + sep) ||
      source === layout.pluginDir ||
      source === layout.pluginDataPath,
  });
  for (const { id, bundleDir } of bundles) {
    await cp(bundleDir, join(plugins, id), { recursive: true });
  }
  await writeFile(
    join(config, "community-plugins.json"),
    JSON.stringify(["zotlit"]),
  );
  await writeFile(
    join(plugins, "zotlit", "mobile-fixture-setup.json"),
    JSON.stringify({ address, key: MOBILE_FIXTURE_KEY }),
  );
}

export async function serveMobileFixture(
  layout: FixtureLayout,
  bundles: readonly FixturePlugin[],
  writeLine: (line: string) => void = console.log,
) {
  const api = await loadMobileFixture(layout);
  const server = await startFakeZoteroServer(api);
  try {
    await prepareMobileVault(layout, bundles, server.url);
  } catch (error) {
    await server.close();
    throw error;
  }
  writeLine(
    JSON.stringify({
      address: server.url,
      key: MOBILE_FIXTURE_KEY,
      account: MOBILE_FIXTURE_ACCOUNT,
    }),
  );
  return server;
}
