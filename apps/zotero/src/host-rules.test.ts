import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const oxlint = join(
  dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
  "bin/oxlint",
);
const config = join(import.meta.dirname, "..", "oxlint.config.ts");
const dir = mkdtempSync(join(tmpdir(), "zotlit-zotero-rules-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const reported = [
  {
    name: "Zotero.debug",
    code: 'Zotero.debug("loaded");',
    rule: "eslint(no-restricted-properties)",
    fix: "getLogger",
  },
  {
    name: "Zotero.HTTP.request",
    code: 'void Zotero.HTTP.request("GET", url);',
    rule: "eslint(no-restricted-properties)",
    fix: "Use fetch",
  },
  {
    name: "monkey-around",
    code: 'import { around } from "monkey-around";\nexport { around };',
    rule: "eslint(no-restricted-imports)",
    fix: "plain assignment",
  },
] as const;

const passed = [
  { name: "fetch", code: "export const response = fetch(url);" },
  { name: "a logger", code: 'logger.debug("loaded");' },
  {
    name: "a local debug",
    code: 'const debug = (text: string) => text; debug("x");',
  },
] as const;

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
  readonly help?: string;
}

const caseFile = (name: string) => `${name.replaceAll(/\W+/g, "-")}.ts`;

function lintAll(): ReadonlyMap<string, { code: string; help: string }[]> {
  const files = [...reported, ...passed].map(({ name, code }) => {
    writeFileSync(join(dir, caseFile(name)), code);
    return caseFile(name);
  });
  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [oxlint, "-c", config, "--format", "json", ...files],
      { cwd: dir, encoding: "utf8" },
    );
  } catch (error) {
    output = (error as { stdout: string }).stdout;
  }
  const byFile = new Map<string, { code: string; help: string }[]>();
  for (const { code, filename, help } of (
    JSON.parse(output) as { diagnostics: readonly Diagnostic[] }
  ).diagnostics) {
    if (!code.includes("no-restricted-")) continue;
    byFile.set(filename, [
      ...(byFile.get(filename) ?? []),
      { code, help: help ?? "" },
    ]);
  }
  return byFile;
}

const reports = lintAll();

describe("Companion host rules", () => {
  it.each(reported)("reports $name", ({ name, rule, fix }) => {
    expect(
      reports
        .get(caseFile(name))
        ?.map(({ code, help }) => ({ code, named: help.includes(fix) })),
    ).toEqual([{ code: rule, named: true }]);
  });

  it.each(passed)("passes $name", ({ name }) => {
    expect(reports.get(caseFile(name))).toBeUndefined();
  });
});
