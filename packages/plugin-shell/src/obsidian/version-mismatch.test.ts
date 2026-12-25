import type { App, Plugin, PluginManifest } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { repairManifest } from "./version-mismatch.ts";

const DIR = ".obsidian/plugins/zotlit";
const STORED = {
  id: "zotlit",
  name: "ZotLit",
  version: "2.2.7",
  minAppVersion: "1.16.2",
  isDesktopOnly: false,
};
const DATA = '{"__VERSION__":11}';

afterEach(() => {
  vi.unstubAllGlobals();
});

function pluginWithFiles() {
  const files = new Map([
    [`${DIR}/manifest.json`, JSON.stringify(STORED, null, 2)],
    [`${DIR}/data.json`, DATA],
  ]);
  const touched: string[] = [];
  const adapter = {
    read: (path: string) => {
      touched.push(path);
      return Promise.resolve(files.get(path)!);
    },
    write: (path: string, text: string) => {
      touched.push(path);
      files.set(path, text);
      return Promise.resolve();
    },
  };
  const loadManifest = vi.fn(() => Promise.resolve());
  const saveLocalStorage = vi.fn();
  const plugin = stubService<Plugin>("Plugin", {
    app: stubService<App>("App", {
      vault: stubService<App["vault"]>("Vault", {
        getName: () => "Thesis",
        adapter: stubService<App["vault"]["adapter"]>("Adapter", adapter),
      }),
      plugins: stubService<App["plugins"]>("Plugins", { loadManifest }),
      saveLocalStorage,
    }),
    manifest: stubService<PluginManifest>("PluginManifest", {
      id: "zotlit",
      dir: DIR,
    }),
  });
  return { plugin, files, touched, loadManifest, saveLocalStorage };
}

it("names the running version in the manifest, rereads it and opens the plugin page", async () => {
  const open = vi.fn();
  vi.stubGlobal("window", { open });
  const { plugin, files, touched, loadManifest, saveLocalStorage } =
    pluginWithFiles();

  await repairManifest(plugin, {
    kind: "older",
    running: "2.2.6",
    manifest: "2.2.7",
  });

  expect(JSON.parse(files.get(`${DIR}/manifest.json`)!)).toEqual({
    ...STORED,
    version: "2.2.6",
  });
  expect(saveLocalStorage).toHaveBeenCalledWith(
    "zotlit-repaired-from",
    "2.2.7",
  );
  expect(loadManifest).toHaveBeenCalledWith(DIR);
  expect(open).toHaveBeenCalledWith(
    "obsidian://show-plugin?vault=Thesis&id=zotlit",
  );
  expect(files.get(`${DIR}/data.json`)).toBe(DATA);
  expect(touched).not.toContain(`${DIR}/data.json`);
});
