import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { assertRuleDescriptions } from "@zotlit/config/oxlint-rule-docs";

import plugin, { vanillaDom } from "./oxlint-plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
  languageOptions: { parserOptions: { lang: "tsx" } },
});

const filename = join(
  import.meta.dirname,
  "../src/obsidian/pdf-annotation-editor/example.tsx",
);
const jsx = [{ messageId: "jsx" }];

tester.run("vanilla-dom", vanillaDom, {
  valid: [
    'const mark = document.createElementNS(svg, "path");',
    "el.createDiv({ cls: 'zt-mark' });",
  ].map((code) => ({ code, filename })),
  invalid: [
    "export const mark = <path d={d} />;",
    "export const marks = <>{paths}</>;",
    "render(<g><path d={d} /></g>, layer);",
  ].map((code) => ({ code, filename, errors: jsx })),
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
