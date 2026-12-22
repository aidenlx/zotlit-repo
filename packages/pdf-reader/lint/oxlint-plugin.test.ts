import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, { documentScope, zprPrefix } from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
  languageOptions: { parserOptions: { lang: "ts" } },
});

const filename = join(import.meta.dirname, "../src/core/viewer/example.ts");
const namespace = 'import * as Effect from "effect/Effect";\n';
const unscoped = [{ messageId: "unscoped" }];

tester.run("document-scope", documentScope, {
  valid: [
    `${namespace}Effect.runSyncWith(readerServices)(record);`,
    `${namespace}Effect.forkIn(flow, scope);`,
    'import { Effect } from "./not-effect.ts";\nEffect.runPromise(flow);',
    "const Effect = { runFork: () => 0 };\nEffect.runFork();",
  ].map((code) => ({ code, filename })),
  invalid: [
    `${namespace}Effect.runPromiseWith(readerServices)(flow);`,
    `${namespace}Effect.runCallbackWith(readerServices)(flow);`,
    `${namespace}Effect.runFork(flow);`,
    `${namespace}Effect.runSync(Effect.forkDetach(flow));`,
    'import { Effect } from "effect";\nEffect.runPromise(flow);',
    'import { runForkWith } from "effect/Effect";\nrunForkWith(readerServices)(flow);',
  ].map((code) => ({ code, filename, errors: unscoped })),
});

const chrome = join(import.meta.dirname, "../src/core/chrome/example.tsx");
const pluginPrefix = [{ messageId: "pluginPrefix" }];

tester.run("zpr-prefix", zprPrefix, {
  valid: [
    'const a = <div className="zpr:flex zpr:gap-1" />;',
    'const css = "data-zt-covered";',
  ].map((code) => ({ code, filename: chrome })),
  invalid: [
    'const a = <div className="zt:flex" />;',
    'const ROW = "zpr:flex zt:gap-2";',
    "el.className = `zt:${size}`;",
    'const a = <div className="!zt:p-1" />;',
  ].map((code) => ({ code, filename: chrome, errors: pluginPrefix })),
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
