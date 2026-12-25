import type { App, Plugin, PluginManifest } from "obsidian";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { Held } from "./version-mismatch.ts";
import { heldNotice, repairManifest } from "./version-mismatch.ts";

const DIR = ".obsidian/plugins/zotlit";
const STORED = {
  id: "zotlit",
  name: "ZotLit",
  version: "2.2.7",
  minAppVersion: "1.16.2",
  isDesktopOnly: false,
};
const DATA = '{"__VERSION__":11}';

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

it("names the running version in the manifest and rereads it", async () => {
  const { plugin, files, touched, loadManifest, saveLocalStorage } =
    pluginWithFiles();

  await repairManifest(plugin, {
    plugin: "ZotLit",
    running: "2.2.6",
    required: "2.2.7",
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
  expect(files.get(`${DIR}/data.json`)).toBe(DATA);
  expect(touched).not.toContain(`${DIR}/data.json`);
});

const plugin = "ZotLit";
const brat = m.notice_version_mismatch_update_brat({ plugin });
const bratStep = `2. ${m.notice_version_mismatch_step_update_brat({ plugin })}`;
const pageStep = `2. ${m.notice_version_mismatch_step_update()}`;

interface Case {
  readonly check: Held;
  readonly listed: boolean;
  readonly line: string;
  readonly actions: readonly string[];
}

it.each<[string, Case]>([
  [
    "a listed release, first stop",
    {
      check: { kind: "older", running: "2.2.6", manifest: "2.2.7" },
      listed: true,
      line: pageStep,
      actions: ["repair"],
    },
  ],
  [
    "a listed release, held",
    {
      check: { kind: "repaired", running: "2.2.6", required: "2.2.7" },
      listed: true,
      line: pageStep,
      actions: ["open-plugin-page", "start-anyway"],
    },
  ],
  [
    "a release build under a beta manifest, first stop",
    {
      check: { kind: "older", running: "2.2.7", manifest: "2.3.0-beta.1" },
      listed: true,
      line: bratStep,
      actions: ["repair"],
    },
  ],
  [
    "a release build held by a beta record",
    {
      check: { kind: "repaired", running: "2.2.7", required: "2.3.0-beta.1" },
      listed: true,
      line: brat,
      actions: ["start-anyway"],
    },
  ],
  [
    "an unlisted plugin at a release, held",
    {
      check: { kind: "repaired", running: "1.0.0", required: "1.0.1" },
      listed: false,
      line: brat,
      actions: ["start-anyway"],
    },
  ],
])("names the update source of %s", (_, { check, listed, line, actions }) => {
  const notice = heldNotice(plugin, check, listed);
  expect(notice.lines).toContain(line);
  expect(notice.actions).toEqual(actions);
});
