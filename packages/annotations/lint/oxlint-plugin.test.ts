import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OxlintConfig } from "oxlint";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vitest";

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

it("refuses a component of a .tsx module in a marks file, and passes its plain functions", async () => {
  const { default: config } = (await import(
    join(import.meta.dirname, "../oxlint.config.ts")
  )) as { default: OxlintConfig };
  const marks = config.overrides?.find(
    ({ rules }) => rules?.["zotlit-annotations/vanilla-dom"] !== undefined,
  );
  const dir = mkdtempSync(join(tmpdir(), "zotlit-vanilla-dom-"));
  try {
    writeFileSync(
      join(dir, "oxlint.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        rules: {
          "no-restricted-imports": marks?.rules?.["no-restricted-imports"],
        },
      }),
    );
    const cases = {
      "component.ts": 'export { MarkPopupVerbs } from "./mark-popup.tsx";',
      "plain.ts": 'export { colorDot, markPopupRow } from "./mark-popup.tsx";',
    };
    for (const [name, code] of Object.entries(cases))
      writeFileSync(join(dir, name), code);
    const oxlint = join(
      dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
      "bin/oxlint",
    );
    let output: string;
    try {
      output = execFileSync(
        process.execPath,
        [
          oxlint,
          "-c",
          "oxlint.json",
          "--format",
          "json",
          ...Object.keys(cases),
        ],
        { cwd: dir, encoding: "utf8" },
      );
    } catch (error) {
      output = (error as { stdout: string }).stdout;
    }
    const { diagnostics } = JSON.parse(output) as {
      diagnostics: readonly { filename: string; help?: string }[];
    };
    expect(diagnostics.map(({ filename }) => filename)).toEqual([
      "component.ts",
    ]);
    expect(diagnostics[0]?.help).toContain("vanilla DOM");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("each rule states what it rejects in meta.docs.description", () => {
  assertRuleDescriptions([plugin]);
});
