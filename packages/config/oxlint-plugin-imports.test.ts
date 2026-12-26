import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { narrowestEntry, noRestrictedModule } from "./oxlint-plugin-imports.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

// The fixture workspace has no node_modules, so each of its packages resolves only its own name.
const inWorkspace = (path: string) =>
  join(import.meta.dirname, "__fixtures__/workspace", path);
const message = "Use the contract.";
const worker = [
  {
    modules: [{ files: ["**/packages/zotero-reads/src/worker/**"], message }],
  },
];
const pluginSource = [
  {
    modules: [
      {
        files: ["**/apps/obsidian/src/**"],
        allowTypeImports: true,
        message,
      },
    ],
  },
];
const effect = [
  {
    modules: [{ files: ["**/packages/plugin-kernel/src/effect.ts"], message }],
  },
];
const wrappers = [
  {
    modules: [
      { files: ["**/packages/plugin-kernel/src/effect.ts"], message },
      { files: ["**/packages/plugin-kernel/src/effect-runtime.ts"], message },
    ],
  },
];
const kernelFile = (name: string) =>
  inWorkspace(`packages/plugin-kernel/src/${name}`);
const kernel = kernelFile("probe.ts");
const contract = inWorkspace("packages/zotero-reads/src/contract/probe.ts");
const script = inWorkspace("apps/obsidian/scripts/replica-benchmark/probe.ts");
const restricted = (source: string) => ({
  messageId: "restricted",
  data: { source, message },
});

tester.run("no-restricted-module", noRestrictedModule, {
  valid: [
    {
      code: 'import { x } from "#contract/item-query.ts";',
      filename: contract,
      options: worker,
    },
    {
      code: 'import { x } from "effect";',
      filename: contract,
      options: worker,
    },
    {
      code: 'import { Effect } from "effect";',
      filename: kernel,
      options: effect,
    },
    {
      code: 'import { it } from "./effect-vitest.ts";',
      filename: kernel,
      options: effect,
    },
    {
      code: 'export * as Effect from "./effect-runtime.ts";',
      filename: kernelFile("effect.ts"),
      options: wrappers,
    },
    {
      code: 'import * as Effect from "./effect-runtime.ts";\nimport { Context } from "./effect.ts";',
      filename: kernelFile("effect-runtime.test.ts"),
      options: wrappers,
    },
    {
      code: 'import { serve } from "./serve.ts";',
      filename: inWorkspace("packages/zotero-reads/src/worker/launch.ts"),
      options: worker,
    },
    {
      code: 'import { floorSyntax } from "#scripts/floor-syntax.ts";',
      filename: script,
      options: pluginSource,
    },
    {
      code: 'import { floorSyntax } from "../floor-syntax.ts";',
      filename: script,
      options: pluginSource,
    },
    {
      code: 'import type { Plugin } from "../../src/zt-main.ts";',
      filename: script,
      options: pluginSource,
    },
    {
      code: 'import { type Plugin } from "../../src/zt-main.ts";',
      filename: script,
      options: pluginSource,
    },
  ],
  invalid: [
    {
      code: 'import { serve } from "#worker/serve.ts";',
      filename: contract,
      options: worker,
      errors: [restricted("#worker/serve.ts")],
    },
    {
      code: 'import { serve } from "@zotlit/zotero-reads/worker/serve.ts";',
      filename: contract,
      options: worker,
      errors: [restricted("@zotlit/zotero-reads/worker/serve.ts")],
    },
    {
      code: 'export * from "./../worker/serve.ts";',
      filename: contract,
      options: worker,
      errors: [restricted("./../worker/serve.ts")],
    },
    {
      code: 'import { Effect } from "./effect.ts";',
      filename: kernel,
      options: effect,
      errors: [restricted("./effect.ts")],
    },
    {
      code: 'import * as runtime from "./effect-runtime.ts";',
      filename: kernelFile("probe.test.ts"),
      options: wrappers,
      errors: [restricted("./effect-runtime.ts")],
    },
    {
      code: 'import { Effect } from "./effect.ts";',
      filename: kernelFile("effect-log.ts"),
      options: wrappers,
      errors: [restricted("./effect.ts")],
    },
    {
      code: 'import type { Effect } from "@zotlit/plugin-kernel/effect.ts";',
      filename: kernel,
      options: effect,
      errors: [restricted("@zotlit/plugin-kernel/effect.ts")],
    },
    {
      code: 'import main from "../../src/zt-main.ts";',
      filename: script,
      options: pluginSource,
      errors: [restricted("../../src/zt-main.ts")],
    },
    {
      code: 'export { x } from "#zt-body.ts";',
      filename: inWorkspace("apps/obsidian/scripts/probe.ts"),
      options: pluginSource,
      errors: [restricted("#zt-body.ts")],
    },
  ],
});

const probe = inWorkspace("packages/entry-probe/src/probe.ts");
const installed = mkdtempSync(join(realpathSync(tmpdir()), "narrowest-entry-"));
after(() => rmSync(installed, { recursive: true, force: true }));
cpSync(
  inWorkspace("packages/entry-probe"),
  join(installed, "node_modules/@zotlit/entry-probe"),
  { recursive: true },
);
const narrower = (names: string, subpaths: string) => ({
  messageId: "narrower",
  data: { source: "@zotlit/entry-probe", names, subpaths },
});

tester.run("narrowest-entry", narrowestEntry, {
  valid: [
    {
      code: 'import { makeClient, Count } from "@zotlit/entry-probe";',
      filename: probe,
    },
    {
      code: 'import { Count, Md5 } from "@zotlit/entry-probe/object";',
      filename: probe,
    },
    {
      code: 'import type { Count } from "@zotlit/entry-probe";',
      filename: probe,
    },
    {
      code: 'import { type Count, type Shape } from "@zotlit/entry-probe";',
      filename: probe,
    },
    {
      code: 'import * as Api from "@zotlit/entry-probe";',
      filename: probe,
    },
    {
      code: 'import { Count } from "./index.ts";',
      filename: probe,
    },
    {
      code: 'import { Effect } from "effect";',
      filename: probe,
    },
    {
      code: 'import { Total } from "@zotlit/entry-probe";',
      filename: probe,
    },
    {
      code: 'import { Count } from "@zotlit/entry-probe/queries";',
      filename: probe,
    },
    {
      code: 'import { Count, Md5 } from "@zotlit/entry-probe";',
      filename: join(
        installed,
        "node_modules/@zotlit/entry-probe/src/probe.ts",
      ),
    },
  ],
  invalid: [
    {
      code: 'import { Count, Md5 } from "@zotlit/entry-probe";',
      filename: probe,
      errors: [narrower("`Count`, `Md5`", "`@zotlit/entry-probe/object`")],
    },
    {
      code: 'import { Count, type Shape, WEB_API_ORIGIN } from "@zotlit/entry-probe";',
      filename: probe,
      errors: [
        narrower(
          "`Count`, `WEB_API_ORIGIN`",
          "`@zotlit/entry-probe/object` and `@zotlit/entry-probe/origin`",
        ),
      ],
    },
  ],
});
