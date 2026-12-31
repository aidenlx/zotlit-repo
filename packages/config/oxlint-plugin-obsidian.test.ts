import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { pluginCodeSettings } from "./oxlint-plugin-code.ts";
import plugin from "./oxlint-plugin-obsidian.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const inPlugin = <T extends object>(each: T) => ({
  ...each,
  settings: pluginCodeSettings,
});

const rule = (name: string) => plugin.rules[name] as never;

tester.run("no-global-this", rule("no-global-this"), {
  valid: ["const w = window;"],
  invalid: [
    {
      code: "const w = globalThis.window;",
      errors: [{ messageId: "avoidGlobal" }],
    },
  ],
});

tester.run("no-static-styles-assignment", rule("no-static-styles-assignment"), {
  valid: ["el.style.setProperty('font-variant', value);"],
  invalid: [
    {
      code: "el.style.setProperty('font-variant', 'small-caps');",
      errors: [{ messageId: "avoidStyleAssignment" }],
    },
  ].map(inPlugin),
});

tester.run("no-restricted-globals", rule("no-restricted-globals"), {
  valid: [
    "window.fetch(url);",
    "const o = { fetch: 1 }; o.fetch;",
    "function f(fetch) { return fetch(1); }",
    "const app = plugin.app; app.vault;",
    "type F = typeof fetch;",
    "plugin.app.loadLocalStorage(k);",
    "store.localStorage.getItem(k);",
    "function f(window: Stub) { return window.localStorage; }",
    {
      code: "Object.keys(window.localStorage);",
      filename: join(
        import.meta.dirname,
        "../obsidian-kit/src/obsidian-device-storage.ts",
      ),
    },
  ],
  invalid: [
    {
      code: "fetch(url);",
      errors: [
        {
          message:
            "Unexpected use of 'fetch'. For ZotLit Cloud, use `layerCloudHttpClient` from `@zotlit/device-grant/transport.ts`. It uses fetch with CORS. For other Obsidian requests, take `HttpClient` from the Layer graph, which each platform provides. In a Worker, use `layerPortHttpClient` from `@zotlit/plugin-kernel/worker/http-port.ts`. It sends them through the window.",
        },
      ],
    },
    {
      code: "localStorage.getItem(k);",
      errors: [{ messageId: "localStorage" }],
    },
    { code: "app.vault.read(f);", errors: [{ messageId: "app" }] },
    ...[
      "window.localStorage.getItem(k);",
      "activeWindow.localStorage.setItem(k, v);",
      "self.localStorage.removeItem(k);",
      "Object.keys(window.localStorage);",
      "window['localStorage'].getItem(k);",
      "(window as Window & typeof globalThis).localStorage.getItem(k);",
      "activeWindow!.localStorage.getItem(k);",
      "const { localStorage } = window;",
      "const { localStorage: store } = activeWindow as Window;",
    ].map((code) => ({ code, errors: [{ messageId: "localStorage" }] })),
    {
      code: "Object.keys(window.localStorage);",
      filename: join(import.meta.dirname, "../notes/src/device-storage.ts"),
      errors: [{ messageId: "localStorage" }],
    },
  ].map(inPlugin),
});

tester.run("no-save-data", rule("no-save-data"), {
  valid: [
    "const plugin = { saveData: async () => {} };",
    "settings.update({ key: value });",
    {
      code: "plugin.saveData(data);",
      filename: join(
        import.meta.dirname,
        "../plugin-services/src/__fixtures__/plugin-data.ts",
      ),
    },
  ],
  invalid: [
    "this.saveData(data);",
    "plugin.saveData({ ...data, key: value });",
    "void ctx.plugin['saveData'](data);",
    "const save = plugin.saveData.bind(plugin);",
    "const { saveData } = plugin;",
    "function f({ saveData: save }: Plugin) { return save(data); }",
  ].map((code) => ({
    code,
    filename: join(
      import.meta.dirname,
      "../notes/src/obsidian/settings-page.ts",
    ),
    errors: [{ messageId: "saveData" }],
  })),
});

tester.run("no-manifest-version", rule("no-manifest-version"), {
  valid: [
    "host.version;",
    "plugin.manifest.id;",
    "const { id, name } = plugin.manifest;",
    "const { version } = plugin;",
    "release.version;",
    "const m = plugin.manifest; m.id;",
    "const m = release; m.version;",
    "const { manifest: { id } } = plugin;",
    "function f(m) { return m.version; } const m = plugin.manifest;",
  ],
  invalid: [
    "plugin.manifest.version;",
    "this.manifest.version;",
    "host.manifest['version'];",
    "ctx.manifest!.version;",
    "manifest.version;",
    "const { version } = plugin.manifest;",
    "const { id, version: running } = this.manifest;",
    "const m = plugin.manifest; m.version;",
    "const m = this.manifest; const { version } = m;",
    "const { manifest: m } = plugin; m.version;",
    "const { manifest: { version } } = plugin;",
    "const { app, manifest: { id, version: v } } = this;",
  ].map((code) => ({ code, errors: [{ messageId: "manifestVersion" }] })),
});

tester.run(
  "prefer-file-manager-trash-file",
  rule("prefer-file-manager-trash-file"),
  {
    valid: [
      "app.fileManager.trashFile(file);",
      "vaults.delete(id);",
      "defaults.delete(key);",
      "class A { #files; f() { this.#files.delete(path); } }",
      "vault.adapter.trashLocal(path);",
      "vault.getFiles();",
    ],
    invalid: [
      "app.vault.delete(file);",
      "this.app.vault.trash(file, true);",
      "vault.delete(file, true);",
      "app?.vault?.trash(file, false);",
      "app.vault!['delete'](file);",
      "class A { #vault; f() { this.#vault.trash(file, system); } }",
      "(this.app as App).vault.delete(file);",
      "(app.vault as Vault).trash(file, true);",
      "obsidianVault.trash(file, false);",
      "const remove = vault.delete.bind(vault);",
    ].map((code) => ({ code, errors: [{ messageId: "trashFile" }] })),
  },
);

describe("oxlint-plugin-obsidian", () => {
  it("leaves out the upstream rules that need types", () => {
    assert.equal(plugin.rules["prefer-create-el"], undefined);
    assert.equal(plugin.rules["no-unsupported-api"], undefined);
  });
});
