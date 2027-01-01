import type {
  App,
  DataAdapter,
  PluginManifest,
  SecretStorage,
  Vault,
} from "obsidian";
import { expect, it, vi } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { OriginTree } from "@zotlit/plugin-services/obsidian/library-source/__fixtures__/library-source.ts";
import { originPools } from "@zotlit/plugin-services/obsidian/library-source/__fixtures__/library-source.ts";
import {
  CONSENTED_ACCOUNT_KEY,
  PENDING_REMOVAL_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/consent.ts";
import {
  LIBRARY_SOURCE_KEY,
  WEB_API_KEY_SECRET_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import type { ShellEntryPlugin } from "@zotlit/plugin-shell/obsidian/entry.ts";
import { UnloadAwarePlugin } from "@zotlit/plugin-shell/obsidian/lifecycle.ts";

import { withMobileFixtureSetup } from "./mobile-fixture-setup.ts";

const marker = ".obsidian/plugins/zotlit/mobile-fixture-setup.json";
const address = "http://127.0.0.1:8765";
const key = "fixture-key";

function fixture(withMarker: boolean, appId = "0123456789abcdef") {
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
    appId,
    vault: stubService<Vault>("Vault", { adapter, configDir: ".obsidian" }),
    saveLocalStorage: (name, value) => device.saveLocalStorage(name, value),
    secretStorage: stubService<SecretStorage>("SecretStorage", {
      setSecret: (name, value) => {
        secrets.set(name, value);
      },
      getSecret: (name) => secrets.get(name) ?? null,
    }),
  });
  const manifest = stubService<PluginManifest>("PluginManifest", {
    id: "zotlit",
    dir: undefined,
  });
  const plugin: ShellEntryPlugin = Object.assign(
    new UnloadAwarePlugin(app, manifest),
    { version: "0.0.0", registerCliCommand: () => {} },
  );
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
  expect([...device.values.keys()]).toEqual([]);
  expect(secrets.size).toBe(0);
});

it("removes only this vault's online library data and consent before starting again", async () => {
  const { files, secrets, device, plugin } = fixture(true);
  files.set(marker, JSON.stringify({ address, key, reset: true }));
  device.saveLocalStorage(CONSENTED_ACCOUNT_KEY, 123);
  device.saveLocalStorage(PENDING_REMOVAL_KEY, true);
  const pool = { ".opaque": { a1: { size: 10, lastModified: 0 } } };
  const kept = { "0123abcd.pdf": { size: 10, lastModified: 0 } };
  const tree: OriginTree = {
    zotlit: {
      "0123456789abcdef": { ...structuredClone(pool), files: kept },
      fedcba9876543210: pool,
    },
  };
  vi.stubGlobal("navigator", {
    storage: { getDirectory: () => originPools(tree)() },
  });
  try {
    await withMobileFixtureSetup(async () => {
      expect(tree).toEqual({
        zotlit: {
          "0123456789abcdef": { files: kept },
          fedcba9876543210: pool,
        },
      });
      expect(device.loadLocalStorage(CONSENTED_ACCOUNT_KEY)).toBeNull();
      expect(device.loadLocalStorage(PENDING_REMOVAL_KEY)).toBeNull();
      expect(secrets.get("zotlit-mobile-fixture")).toBe(key);
      expect(files.has(marker)).toBe(false);
      return undefined;
    })(plugin);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("removes the library data only after the instance before it has closed its copy", async () => {
  const { files, plugin } = fixture(true);
  files.set(marker, JSON.stringify({ address, key, reset: true }));
  const vault = "0123456789abcdef";
  const pool = { ".opaque": { a1: { size: 10, lastModified: 0 } } };
  const store: OriginTree = { [vault]: structuredClone(pool) };
  vi.stubGlobal("navigator", {
    storage: { getDirectory: () => originPools({ zotlit: store })() },
  });
  const held = new AsyncDisposableStack();
  const before = new UnloadAwarePlugin(plugin.app, plugin.manifest);
  await before.waitForPreviousAndHoldRelease(held);
  let copyAtClose: unknown;
  held.defer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    copyAtClose = structuredClone(store[vault]);
  });
  try {
    before.unload();
    await Promise.all([
      held.disposeAsync(),
      withMobileFixtureSetup(async () => undefined)(plugin),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(copyAtClose).toEqual(pool);
  expect(store).toEqual({});
});

it("applies a reset marker when the vault has no stored replica yet", async () => {
  const { files, device, plugin } = fixture(true);
  files.set(marker, JSON.stringify({ address, key, reset: true }));
  vi.stubGlobal("navigator", {
    storage: {
      getDirectory: async () => ({
        getDirectoryHandle: async () => {
          throw new DOMException("No zotlit folder", "NotFoundError");
        },
      }),
    },
  });
  try {
    await withMobileFixtureSetup(async () => {
      expect(files.has(marker)).toBe(false);
      expect(device.loadLocalStorage(LIBRARY_SOURCE_KEY)).toBe("web-api");
      return undefined;
    })(plugin);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("removes the pool of an iOS vault, whose app ID is its documents path, and keeps the other vault under documents", async () => {
  const { files, plugin } = fixture(true, "documents/My Vault");
  files.set(marker, JSON.stringify({ address, key, reset: true }));
  const pool = { ".opaque": { a1: { size: 10, lastModified: 0 } } };
  const tree: OriginTree = {
    zotlit: {
      documents: { "My Vault": structuredClone(pool), "My Vault 2": pool },
    },
  };
  vi.stubGlobal("navigator", {
    storage: { getDirectory: () => originPools(tree)() },
  });
  try {
    await withMobileFixtureSetup(async () => undefined)(plugin);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(tree).toEqual({ zotlit: { documents: { "My Vault 2": pool } } });
});
