import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noAppKindBranch,
  noDynamicModule,
  noFileUrlPathname,
  noFreshRootUnmount,
  noNodeBuiltin,
  noObsidianGlobalAtLoad,
  noObsidianSleep,
} from "./oxlint-plugin-runtime.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const message = "Node is absent here.";
const options = [{ message }];
const builtin = (name: string) => ({
  messageId: "builtin",
  data: { name, message },
});

tester.run("no-node-builtin", noNodeBuiltin, {
  valid: [
    { code: 'import { m } from "@zotlit/shared/m.ts";', options },
    { code: 'import fflate from "fflate";', options },
    { code: 'import { path } from "./node:path.ts";', options },
    { code: "await import(specifier);", options },
  ],
  invalid: [
    {
      code: 'import { readFile } from "node:fs";',
      options,
      errors: [builtin("node:fs")],
    },
    { code: 'import path from "path";', options, errors: [builtin("path")] },
    {
      code: 'import type { Stats } from "node:fs";',
      options,
      errors: [builtin("node:fs")],
    },
    {
      code: 'export { join } from "node:path"; export * from "os";',
      options,
      errors: [builtin("node:path"), builtin("os")],
    },
    {
      code: 'await import("node:url"); require("zlib");',
      options,
      errors: [builtin("node:url"), builtin("zlib")],
    },
    {
      code: 'import { readFile } from "node:fs/promises"; import { posix } from "path/posix";',
      options,
      errors: [builtin("node:fs/promises"), builtin("path/posix")],
    },
    {
      code: 'import { DatabaseSync } from "node:sqlite";',
      options,
      errors: [builtin("node:sqlite")],
    },
  ],
});

const appKind = (name: string) => ({ messageId: "appKind", data: { name } });

tester.run("no-app-kind-branch", noAppKindBranch, {
  valid: [
    { code: "if (Platform.isMacOS) inset();" },
    { code: "const narrow = Platform.isMobile;" },
    { code: "const kind = other.isDesktopApp;" },
  ],
  invalid: [
    {
      code: "if (Platform.isDesktopApp) startDesktop();",
      errors: [appKind("isDesktopApp")],
    },
    {
      code: "const mobile = Platform.isMobileApp;",
      errors: [appKind("isMobileApp")],
    },
  ],
});

const pathname = { messageId: "pathname" };

tester.run("no-file-url-pathname", noFileUrlPathname, {
  valid: [
    {
      code: 'const script = fileURLToPath(new URL("./run.ts", import.meta.url));',
    },
    { code: 'const route = new URL(request.url, "http://host").pathname;' },
    { code: "const page = url.pathname;" },
  ],
  invalid: [
    {
      code: 'const script = new URL("../scripts/run.ts", import.meta.url).pathname;',
      errors: [pathname],
    },
    {
      code: "const here = new URL(import.meta.url).pathname;",
      errors: [pathname],
    },
  ],
});

const only = { modules: ["eta", "eta/core"], message: "Use the engine." };
const loaded = (name: string) => ({
  messageId: "module",
  data: { name, message: only.message },
});

tester.run("no-dynamic-module", noDynamicModule, {
  valid: [
    { code: 'await import("liquidjs"); require("yaml");', options: [only] },
    { code: "await import(specifier);", options: [only] },
  ],
  invalid: [
    {
      code: 'const { Eta } = await import("eta");',
      options: [only],
      errors: [loaded("eta")],
    },
    {
      code: 'await import(`eta/core`); require("eta");',
      options: [only],
      errors: [loaded("eta/core"), loaded("eta")],
    },
  ],
});

const inPackage = (path: string) => join(import.meta.dirname, "..", path);
const kernel = inPackage("plugin-kernel/src/probe.ts");
const core = inPackage("annotations/src/core/probe.ts");
const worker = inPackage("shared/src/probe.ts");
const atLoad = (name: string, zone: "host-free" | "Worker") => ({
  messageId: "atLoad",
  data: {
    name,
    zone,
    runsIn:
      zone === "Worker"
        ? "a Web Worker on each host"
        : "a renderer on each host",
  },
});

tester.run("no-obsidian-global-at-load", noObsidianGlobalAtLoad, {
  valid: [
    {
      code: "export function panel() { return createDiv(); }",
      filename: kernel,
    },
    {
      code: "export const later = () => activeDocument.body;",
      filename: core,
    },
    {
      code: "export class Box { el = createEl('div'); }",
      filename: core,
    },
    { code: "const activeWindow = self; activeWindow.x;", filename: kernel },
    {
      code: "export const el = createDiv();",
      filename: inPackage("obsidian-kit/src/probe.ts"),
    },
    {
      code: "export const el = createDiv();",
      filename: inPackage("annotations/src/obsidian/probe.ts"),
    },
    {
      code: "export const el = createDiv();",
      filename: inPackage("annotations/src/core/probe.test.ts"),
    },
  ],
  invalid: [
    {
      code: "export const doc = activeDocument;",
      filename: kernel,
      errors: [atLoad("activeDocument", "host-free")],
    },
    {
      code: "const panel = createDiv({ cls: 'zt-panel' });\nexport { panel };",
      filename: core,
      errors: [atLoad("createDiv", "host-free")],
    },
    {
      code: "export const win = window.activeWindow;",
      filename: core,
      errors: [atLoad("activeWindow", "host-free")],
    },
    {
      code: "export class Box { static el = createEl('div'); }",
      filename: kernel,
      errors: [atLoad("createEl", "host-free")],
    },
    {
      code: "export const frame = (() => nextFrame())();",
      filename: worker,
      errors: [atLoad("nextFrame", "Worker")],
    },
  ],
});

const sleep = { messageId: "sleep" };

tester.run("no-obsidian-sleep", noObsidianSleep, {
  valid: [
    { code: 'import { delay } from "@zotlit/shared/async"; await delay(10);' },
    { code: "const sleep = (ms) => delay(ms); await sleep(10);" },
    { code: "function wait(window) { return window.sleep(10); }" },
    { code: "await clock.sleep(10); const { sleep } = clock;" },
    { code: "activeWindow.setTimeout(done, 10);" },
    { code: "const win = makeClock(); await win.sleep(10);" },
  ],
  invalid: [
    { code: "await sleep(10);", errors: [sleep] },
    { code: "await activeWindow.sleep(10);", errors: [sleep] },
    { code: 'await window["sleep"](10);', errors: [sleep] },
    {
      code: "await self.sleep(10); await globalThis.sleep(10);",
      errors: [sleep, sleep],
    },
    { code: "const wait = sleep;", errors: [sleep] },
    { code: "const { sleep } = globalThis;", errors: [sleep] },
    {
      code: "await globalThis.sleep(10); const { sleep } = globalThis;",
      languageOptions: { globals: { globalThis: "readonly" } },
      errors: [sleep, sleep],
    },
    {
      code: "await el.win.sleep(10); await activeDocument.win.sleep(10);",
      errors: [sleep, sleep],
    },
    {
      code: "await window.activeWindow.sleep(10); await activeDocument.defaultView?.sleep(10);",
      errors: [sleep, sleep],
    },
  ],
});

const freshRoot = { messageId: "freshRoot" };
const client = 'import { createRoot } from "react-dom/client";\n';

tester.run("no-fresh-root-unmount", noFreshRootUnmount, {
  valid: [
    `${client}const root = createRoot(el); root.render(view); root.unmount();`,
    `${client}roots.get(el)?.unmount();`,
    `${client}function drop(root) { root.unmount(); }`,
    'import { createRoot } from "./roots.ts";\ncreateRoot(el).unmount();',
    `${client}const root = createRoot(el); export const close = () => root.unmount(); root.render(view);`,
  ].map((code) => ({ code })),
  invalid: [
    `${client}createRoot(anchor).unmount();`,
    'import { createRoot as rootOf } from "react-dom/client";\nrootOf(anchor).unmount();',
    'import * as ReactDOM from "react-dom/client";\nReactDOM.createRoot(anchor).unmount();',
    'import ReactDOM from "react-dom/client";\nReactDOM.createRoot(anchor).unmount();',
    'import { createRoot } from "preact/compat/client";\ncreateRoot(anchor).unmount();',
    `${client}const root = createRoot(anchor); root.unmount();`,
    `${client}const make = createRoot;\nmake(anchor).unmount();`,
  ].map((code) => ({ code, errors: [freshRoot] })),
});
