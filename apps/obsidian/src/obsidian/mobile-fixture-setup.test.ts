import type {
  App,
  DataAdapter,
  PluginManifest,
  SecretStorage,
  Vault,
} from "obsidian";
import { expect, it } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  LIBRARY_SOURCE_KEY,
  WEB_API_KEY_SECRET_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { ShellEntryPlugin } from "@zotlit/plugin-shell/obsidian/entry.ts";

import { withMobileFixtureSetup } from "./mobile-fixture-setup.ts";

const marker = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const address = "http://127.0.0.1:8765";
const key = "fixture-key";

function fixture(withMarker: boolean) {
  const files = new Map<string, string>(
    withMarker ? [[marker, JSON.stringify({ address, key })]] : [],
  );
  const secrets = new Map<string, string>();
  const device = new MemoryDeviceStorage();
  const adapter = stubService<DataAdapter>("DataAdapter", {
    exists: async (path) => files.has(path),
    read: async (path) => files.get(path)!,
    remove: async (path) => {
      files.delete(path);
    },
  });
  const app = stubService<App>("App", {
    vault: stubService<Vault>("Vault", { adapter, configDir: ".obsidian" }),
    saveLocalStorage: (name, value) => device.saveLocalStorage(name, value),
    secretStorage: stubService<SecretStorage>("SecretStorage", {
      setSecret: (name, value) => {
        secrets.set(name, value);
      },
      getSecret: (name) => secrets.get(name) ?? null,
    }),
  });
  const plugin = stubService<ShellEntryPlugin>("Plugin", {
    app,
    manifest: stubService<PluginManifest>("PluginManifest", {
      id: "zotlit",
      dir: undefined,
    }),
  });
  return { files, secrets, device, plugin };
}

it("selects the online library and stores the Fixture address and secret before startup, once", async () => {
  const { files, secrets, device, plugin } = fixture(true);
  const read = () => ({
    source: device.loadLocalStorage(LIBRARY_SOURCE_KEY),
    address: device.loadLocalStorage("zotlit-zotero-web-api-url"),
    root: device.loadLocalStorage("zotlit-online-library-root"),
    secret: secrets.get(
      String(device.loadLocalStorage(WEB_API_KEY_SECRET_KEY)),
    ),
  });
  const builds: ReturnType<typeof read>[] = [];
  const start = withMobileFixtureSetup(async () => {
    builds.push(read());
    return undefined;
  });

  await start(plugin);
  expect(builds).toEqual([
    { source: "web-api", address, root: "web", secret: key },
  ]);
  expect(files.has(marker)).toBe(false);
  expect([...device.values.values()].join("\n")).not.toContain(key);

  device.saveLocalStorage(LIBRARY_SOURCE_KEY, "file");
  device.saveLocalStorage("zotlit-zotero-web-api-url", null);
  device.saveLocalStorage("zotlit-online-library-root", null);
  device.saveLocalStorage(WEB_API_KEY_SECRET_KEY, "manual-key");
  secrets.set("manual-key", "changed-key");
  await start(plugin);
  expect(builds[1]).toEqual({
    source: "file",
    address: null,
    root: null,
    secret: "changed-key",
  });
});

it("starts a vault without a Fixture marker without changing device settings", async () => {
  const { secrets, device, plugin } = fixture(false);
  let started = false;
  await withMobileFixtureSetup(async () => {
    started = true;
    return undefined;
  })(plugin);
  expect(started).toBe(true);
  expect(device.keys()).toEqual([]);
  expect(secrets.size).toBe(0);
});
