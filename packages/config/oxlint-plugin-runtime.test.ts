import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noAppKindBranch,
  noDynamicModule,
  noFileUrlPathname,
  noFreshRootUnmount,
  noNodeBuiltin,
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
