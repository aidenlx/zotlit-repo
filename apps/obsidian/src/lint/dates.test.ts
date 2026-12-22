import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { datePattern, dateGlobals, dateTypes } from "@zotlit/config/oxlint";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

const oxlint = join(
  dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
  "bin/oxlint",
);
const dir = mkdtempSync(join(tmpdir(), "zotlit-date-rule-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(
  join(dir, "oxlint.json"),
  JSON.stringify({
    plugins: ["typescript"],
    categories: { correctness: "off" },
    rules: {
      "no-restricted-globals": ["error", dateGlobals],
      "typescript/no-restricted-types": ["error", dateTypes],
      "no-restricted-imports": ["error", { patterns: [datePattern] }],
    },
  }),
);

const reported = [
  ["Date.now()", "const at = Date.now();", "global"],
  ["a Date type argument", "type Dates = Array<Date>;", "type"],
  ["a dayjs plugin", 'import utc from "dayjs/plugin/utc";', "library"],
] as const;

const passed = [
  ["a library that only shares a prefix", 'import x from "dayjsx";'],
] as const;

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
  readonly help?: string;
}

const caseFile = (name: string) => `${name.replaceAll(/\W+/g, "-")}.ts`;

function lintAll(): ReadonlyMap<string, { code: string; text: string }[]> {
  const files = [...reported, ...passed].map(([name, code]) => {
    writeFileSync(join(dir, caseFile(name)), code);
    return caseFile(name);
  });
  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [oxlint, "-c", "oxlint.json", "--format", "json", ...files],
      { cwd: dir, encoding: "utf8" },
    );
  } catch (error) {
    output = (error as { stdout: string }).stdout;
  }
  const byFile = new Map<string, { code: string; text: string }[]>();
  for (const { code, filename, message, help } of (
    JSON.parse(output) as { diagnostics: readonly Diagnostic[] }
  ).diagnostics)
    byFile.set(filename, [
      ...(byFile.get(filename) ?? []),
      { code, text: `${message} ${help ?? ""}` },
    ]);
  return byFile;
}

const fix = stringContaining("Temporal outside Effect and DateTime");
const rules = {
  global: "eslint(no-restricted-globals)",
  type: "typescript(no-restricted-types)",
  library: "eslint(no-restricted-imports)",
};
const reports = lintAll();

describe("date rule", () => {
  it.each(reported)("reports %s", (name, _, rule) => {
    expect(reports.get(caseFile(name))).toEqual([
      { code: rules[rule], text: fix },
    ]);
  });

  it.each(passed)("passes %s", (name) => {
    expect(reports.get(caseFile(name))).toBeUndefined();
  });
});
