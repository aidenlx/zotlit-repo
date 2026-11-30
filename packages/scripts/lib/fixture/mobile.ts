import { access, cp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import { READ_ALL_ACCESS } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  FIXTURE_CONTROL_PREFIX,
  jsonPost,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import type { FixturePlugin } from "./build.ts";
import { buildFixture } from "./build.ts";
import type { FixtureLayout } from "./layout.ts";

export const MOBILE_FIXTURE_ACCOUNT = {
  userID: 7_700_001,
  username: "fixture-reader",
} as const;
export const MOBILE_FIXTURE_KEY = "f17e00000000000000000001";
export const MOBILE_FIXTURE_SECOND_ACCOUNT = {
  userID: 7_700_002,
  username: "fixture-other-reader",
} as const;
export const MOBILE_FIXTURE_SECOND_KEY = "f17e00000000000000000002";

export async function loadMobileFixture(
  layout: FixtureLayout,
  account:
    | typeof MOBILE_FIXTURE_ACCOUNT
    | typeof MOBILE_FIXTURE_SECOND_ACCOUNT = MOBILE_FIXTURE_ACCOUNT,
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
  const api = new FakeZoteroApi(account);
  const primary = account.userID === MOBILE_FIXTURE_ACCOUNT.userID;
  try {
    api.loadLibraries(
      exportWebApiLibraries(sqlite, { ...account, personalOnly: !primary }),
    );
  } finally {
    sqlite.close();
  }
  api.addKey(primary ? MOBILE_FIXTURE_KEY : MOBILE_FIXTURE_SECOND_KEY, {
    user: READ_ALL_ACCESS.user,
    ...(primary && { groups: READ_ALL_ACCESS.groups }),
  });
  return api;
}

async function loadMobileFixtureAccounts(layout: FixtureLayout) {
  return [
    await loadMobileFixture(layout),
    await loadMobileFixture(layout, MOBILE_FIXTURE_SECOND_ACCOUNT),
  ] as const;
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
  await writeSetupMarker(layout, address);
}

function writeSetupMarker(
  layout: FixtureLayout,
  address: string,
  { reset = false }: { reset?: boolean } = {},
) {
  return writeFile(
    join(
      mobileFixtureVault(layout),
      ".obsidian",
      "plugins",
      "zotlit",
      "mobile-fixture-setup.json",
    ),
    JSON.stringify({
      address,
      key: MOBILE_FIXTURE_KEY,
      ...(reset && { reset }),
    }),
  );
}

export interface MobileFixtureOptions {
  readonly host?: string;
  readonly port?: number;
  readonly advertise?: string;
  readonly tunnel?: string;
  readonly writeLine?: (line: string) => void;
}

function lanAddress(): string | undefined {
  for (const addresses of Object.values(networkInterfaces()))
    for (const address of addresses ?? [])
      if (address.family === "IPv4" && !address.internal)
        return address.address;
  return undefined;
}

function tunnelOrigin(tunnel: string): string {
  const url = new URL(tunnel);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "--tunnel must be an HTTPS origin, such as https://fixture.example.org",
    );
  return url.origin;
}

function mobileAddressPath(layout: FixtureLayout): string {
  return join(layout.root, "mobile-fixture-address.txt");
}

export async function controlMobileFixture(
  layout: FixtureLayout,
  operation: "reset" | "stop",
) {
  const address = await readFile(mobileAddressPath(layout), "utf8");
  const response = await fetch(
    `${address}${FIXTURE_CONTROL_PREFIX}/mobile-${operation}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  if (!response.ok) throw new Error(await response.text());
}

export async function serveMobileFixture(
  layout: FixtureLayout,
  bundles: readonly FixturePlugin[],
  {
    host = "0.0.0.0",
    port = 0,
    advertise,
    tunnel,
    writeLine = console.log,
  }: MobileFixtureOptions = {},
) {
  const advertisedOrigin =
    tunnel === undefined ? undefined : tunnelOrigin(tunnel);
  const advertisedHost =
    advertise ?? (host === "0.0.0.0" ? lanAddress() : host);
  if (!advertisedOrigin && (!advertisedHost || advertisedHost === "0.0.0.0"))
    throw new Error(
      "No LAN address found; pass --advertise with the host's Wi-Fi address or --host 127.0.0.1 for loopback only",
    );
  const [primary, other] = await loadMobileFixtureAccounts(layout);
  let api = primary;
  const additionalApis = [other];
  const server = await startFakeZoteroServer(() => api, {
    host,
    port,
    advertisedHost,
    advertisedOrigin,
    additionalApis,
    control: (url, incoming, outgoing) => {
      const reset = url.pathname === `${FIXTURE_CONTROL_PREFIX}/mobile-reset`;
      const stop = url.pathname === `${FIXTURE_CONTROL_PREFIX}/mobile-stop`;
      if (!reset && !stop) return new Response(null, { status: 404 });
      return jsonPost(incoming, async () => {
        if (reset) {
          const [next, nextOther] = await loadMobileFixtureAccounts(layout);
          await writeSetupMarker(layout, server.url, { reset: true });
          api = next;
          additionalApis[0] = nextOther;
          server.resetApiControls();
        } else {
          await rm(mobileAddressPath(layout), { force: true });
          outgoing.once("finish", () => {
            void server.close();
          });
        }
        return new Response(null, { status: 204 });
      });
    },
  });
  const localAddress = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${server.port}`;
  try {
    await prepareMobileVault(layout, bundles, server.url);
    await writeFile(mobileAddressPath(layout), localAddress);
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
  writeLine(`Fixture Web API: ${server.url}`);
  writeLine(`Desktop control page: ${localAddress}/__fixture/library`);
  writeLine(
    `Use ${localAddress} for pnpm fixture change and pnpm fixture api on the desktop.`,
  );
  if (advertisedOrigin)
    writeLine(`Forward the HTTPS tunnel to ${localAddress}`);
  writeLine(
    "To refresh an existing Fixture before copying a phone vault, run pnpm fixture once, then start pnpm fixture mobile.",
  );
  writeLine(`Phone vault: ${mobileFixtureVault(layout)}`);
  writeLine(
    "iPhone: copy the whole vault to a synced folder (for example iCloud Drive/Obsidian), then open it in Obsidian.",
  );
  writeLine(
    'Android phone or emulator: create a vault in Documents through Obsidian, run adb push "<Phone vault path>/." "/sdcard/Documents/<that vault>/", then reload Obsidian.',
  );
  writeLine(
    "iOS Simulator: use xcrun simctl get_app_container booted md.obsidian data, copy the vault into its Documents folder, and open it in Obsidian.",
  );
  writeLine(
    "Use a fresh destination folder for every first-build check. Include the .obsidian folder, enable community plugins, and keep this command running.",
  );
  return server;
}
