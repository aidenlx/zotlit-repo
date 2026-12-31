import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { HOST_READS, INERT_SERVICES } from "./host-reads.ts";
import {
  noAppKindBranch,
  noDynamicModule,
  noFileUrlPathname,
  noFreshRootUnmount,
  noInertService,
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

const inRepo = (path: string) => join(import.meta.dirname, "../..", path);
const PAST = "2000-01-01";
const FUTURE = "9999-12-31";
const why = "the reason";

const SHARED = "packages/account/src/obsidian/callback-link.ts";
const DESKTOP = "packages/template-workbench/src/desktop/view/register.ts";
const MOBILE = "apps/obsidian/src/mobile/open-attachment.ts";

const kind = (name: string, allowed = 0) => ({
  messageId: "appKind",
  data: { name, allowed },
});
const constant = (name: string, zone: string) => ({
  messageId: "constant",
  data: { name, zone },
});
const keep = (reads: Record<string, number>, until?: string) => ({
  filename: inRepo(SHARED),
  options: [
    { reads: [{ file: SHARED, reads, why, ...(until ? { until } : {}) }] },
  ],
});

tester.run("no-app-kind-branch", noAppKindBranch, {
  valid: [
    { code: "if (Platform.isMacOS) inset();", filename: inRepo(SHARED) },
    {
      code: "const focus = Platform.hasPhysicalKeyboard && useIsPhone();",
      filename: inRepo(SHARED),
    },
    {
      code: "interface Facts { readonly isMobile: boolean }",
      filename: inRepo(SHARED),
    },
    {
      code: "const close = platform.isAndroidApp ? back : done;",
      filename: inRepo(MOBILE),
    },
    {
      code: "if (Platform.isPhone) a(); if (Platform.isPhone) b();",
      ...keep({ isPhone: 2 }),
    },
    { code: "if (Platform.isMobile) a();", ...keep({ isMobile: 1 }, FUTURE) },
  ],
  invalid: [
    ...[
      ["if (Platform.isDesktopApp) startDesktop();", "isDesktopApp"],
      ["const mobile = Platform.isMobileApp;", "isMobileApp"],
      [
        "if (platform.isDesktopApp && signingIn) focusSettingsWindow();",
        "isDesktopApp",
      ],
      ["const host = { desktop: env.platform.isDesktopApp };", "isDesktopApp"],
      [
        "if (!Platform.isMobile) save(downloadFile(data, filename));",
        "isMobile",
      ],
      [
        "const rows = [...(Platform.isMobile ? [] : [pandocEngineDefinition(ctx)])];",
        "isMobile",
      ],
      ["const wide = platform.isDesktop;", "isDesktop"],
      ["const { isTablet } = Platform;", "isTablet"],
      ["const open = ({ isIosApp: ios }) => ios;", "isIosApp"],
      ['const android = Platform["isAndroidApp"];', "isAndroidApp"],
    ].map(([code, name]) => ({
      code: code!,
      filename: inRepo(SHARED),
      errors: [kind(name!)],
    })),
    {
      code: 'const host = Platform.isIosApp ? "ios" : Platform.isAndroidApp ? "android" : Platform.isMobile ? "mobile" : "desktop";',
      filename: inRepo(SHARED),
      errors: [kind("isIosApp"), kind("isAndroidApp"), kind("isMobile")],
    },
    {
      code: "if (!Platform.isDesktopApp) return () => {};",
      filename: inRepo(DESKTOP),
      errors: [constant("isDesktopApp", "desktop")],
    },
    {
      code: "if (Platform.isPhone) a(); const { isDesktopApp } = Platform;",
      filename: inRepo(DESKTOP),
      errors: [
        constant("isPhone", "desktop"),
        constant("isDesktopApp", "desktop"),
      ],
    },
    {
      code: "if (Platform.isMobile || Platform.isPhone) a();",
      filename: inRepo(MOBILE),
      errors: [constant("isMobile", "mobile")],
    },
    {
      code: "if (Platform.isPhone) a(); if (Platform.isPhone) b();",
      ...keep({ isPhone: 1 }),
      errors: [kind("isPhone", 1), kind("isPhone", 1)],
    },
    {
      code: "if (Platform.isDesktopApp) a();",
      ...keep({ isMobile: 1 }),
      errors: [
        {
          messageId: "lowered",
          data: { subject: "`isMobile`", allowed: 1, found: 0 },
        },
        kind("isDesktopApp"),
      ],
    },
    {
      code: "if (Platform.isMobile) a();",
      ...keep({ isMobile: 1 }, PAST),
      errors: [
        {
          messageId: "expired",
          data: { subject: "`isMobile`", until: PAST, why },
        },
      ],
    },
  ],
});

const STAND_INS = "apps/obsidian/src/mobile/stand-ins.ts";
const inert = (member: string, service = "LocalServer") => ({
  messageId: "inert",
  data: { service, member },
});
const serves = (members: string, before = "") => ({
  code: `import { Effect, Option, Stream } from "effect";\n${before}\nLocalServer.of({ ${members} });`,
  filename: inRepo(STAND_INS),
});
const fill = (members: number, until = FUTURE) => ({
  options: [
    {
      services: [
        { file: STAND_INS, service: "LocalServer", members, why, until },
      ],
    },
  ],
});

tester.run("no-inert-service", noInertService, {
  valid: [
    serves("insert: Option.none(), other: Effect.succeed(Option.none())"),
    serves("follow: Effect.fn('x')((url) => Effect.succeed(url))"),
    serves("current: source.current, changes: Stream.fromQueue(queue)"),
    serves(
      "open: Effect.fn('x')(function* (file) { yield* workspace.open(file); })",
    ),
    serves("port: Effect.succeed(readPort())"),
    serves("current: Effect.succeed(state)", "let state = null;"),
    serves("read: () => shape", "const shape = { again: () => shape };"),
    serves("held: held(port)", "const held = () => Effect.succeed(port());"),
    { ...serves("a: null, b: false"), ...fill(2) },
    {
      ...serves("a: null"),
      filename: inRepo("packages/account/src/obsidian/feature.ts"),
    },
    {
      ...serves("a: null"),
      filename: inRepo("apps/obsidian/src/mobile/__fixtures__/keep-stand.ts"),
    },
  ],
  invalid: [
    ...[
      "null",
      "false",
      '""',
      "[]",
      "undefined",
      "() => {}",
      "() => false",
      "Effect.void",
      "Stream.never",
      "Stream.empty",
      "Stream.make([])",
      "Effect.sync(() => -1)",
      "Effect.succeed(null)",
      "Effect.succeed([])",
      'Effect.succeed({ kind: "unavailable" } as const)',
      "Effect.succeed(new Set<string>())",
      'Effect.fail(new Unavailable({ why: "desktop only" }))',
      "Effect.fn('x')(() => Effect.void)",
      "Effect.fn('x')(() => { return Effect.succeed(null); })",
      "Effect.fn('x')(() => Effect.succeed({ resolve: () => null }))",
    ].map((value) => ({
      ...serves(`member: ${value}`),
      errors: [inert("member")],
    })),
    {
      ...serves(
        "current: Effect.succeed(prefSnapshot), changes: held(prefSnapshot)",
        'const prefSnapshot = { prefs: new Map(), dataDir: "" }; const held = (value) => Stream.concat(Stream.succeed(value), Stream.never);',
      ),
      errors: [inert("current"), inert("changes")],
    },
    {
      ...serves(
        "wait: Effect.succeed(none.value), prepare: (path) => Effect.succeed({ path })",
        "const none = { value: [] };",
      ),
      errors: [inert("wait")],
    },
    {
      code: 'import { Layer } from "effect"; Layer.succeed(Prompt, { ask: () => null });',
      filename: inRepo("packages/library-view/src/desktop/feature.ts"),
      errors: [inert("ask", "Prompt")],
    },
    {
      ...serves("a: null, b: false"),
      ...fill(1),
      errors: [inert("a"), inert("b")],
    },
    {
      ...serves("a: null"),
      ...fill(2),
      errors: [
        {
          messageId: "lowered",
          data: { subject: "`LocalServer`", allowed: 2, found: 1 },
        },
      ],
    },
    {
      ...serves("a: null"),
      ...fill(1, PAST),
      errors: [
        {
          messageId: "expired",
          data: { subject: "`LocalServer`", until: PAST, why },
        },
      ],
    },
  ],
});

it("allows host reads and inert services only in files that exist", () => {
  assert.deepEqual(
    [...HOST_READS, ...INERT_SERVICES]
      .map(({ file }) => file)
      .filter((file) => !existsSync(inRepo(file))),
    [],
    "Take the file out of packages/config/host-reads.ts.",
  );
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
