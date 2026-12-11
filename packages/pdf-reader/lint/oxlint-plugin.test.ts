import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, { documentScope } from "./oxlint-plugin.ts";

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
    `${namespace}forkIn(held.scope, Effect.gen(function* () {}));`,
    `${namespace}settleIn(held.scope, flow, { interrupted: null });`,
    `${namespace}Effect.runSyncWith(readerServices)(record);`,
    `${namespace}Effect.forkIn(flow, scope);`,
    `${namespace}Effect.forkChild(flow);`,
    'import { Effect } from "./not-effect.ts";\nEffect.runPromise(flow);',
    "const Effect = { runFork: () => 0 };\nEffect.runFork();",
  ].map((code) => ({ code, filename })),
  invalid: [
    `${namespace}Effect.runPromiseWith(readerServices)(flow);`,
    `${namespace}Effect.runForkWith(readerServices)(flow);`,
    `${namespace}Effect.runPromiseExitWith(readerServices)(flow);`,
    `${namespace}Effect.runCallbackWith(readerServices)(flow);`,
    `${namespace}Effect.runPromise(flow);`,
    `${namespace}Effect.runFork(flow);`,
    `${namespace}const run = Effect.runPromiseWith;`,
    `${namespace}Effect.runSync(Effect.forkDetach(flow));`,
    'import * as E from "effect/Effect";\nE.runFork(flow);',
    'import { Effect } from "effect";\nEffect.runPromise(flow);',
    'import { runForkWith } from "effect/Effect";\nrunForkWith(readerServices)(flow);',
  ].map((code) => ({ code, filename, errors: unscoped })),
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
