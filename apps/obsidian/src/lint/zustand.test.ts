import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { baseImports } from "@zotlit/config/oxlint";
import { commonImports } from "@zotlit/config/oxlint-plugin-code";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

const oxlint = join(
  dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
  "bin/oxlint",
);
const dir = mkdtempSync(join(tmpdir(), "zotlit-zustand-rule-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const reported = [
  ["zustand", 'import { create } from "zustand";'],
  ["a zustand subpath", 'import { persist } from "zustand/middleware";'],
] as const;

const passed = [
  ["Effect Atom", 'import { Atom } from "effect/unstable/reactivity";'],
  ["a package that only shares a prefix", 'import x from "zustandx";'],
] as const;

const caseFile = (name: string) => `${name.replaceAll(/\W+/g, "-")}.ts`;

interface Diagnostic {
  readonly code: string;
  readonly filename: string;
  readonly help?: string;
}

function lint(label: string, options: unknown): ReadonlyMap<string, string[]> {
  const config = join(dir, `${label}.json`);
  writeFileSync(
    config,
    JSON.stringify({
      categories: { correctness: "off" },
      rules: { "no-restricted-imports": ["error", options] },
    }),
  );
  const files = [...reported, ...passed].map(([name, code]) => {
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
  const byFile = new Map<string, string[]>();
  for (const { filename, help } of (
    JSON.parse(output) as { diagnostics: readonly Diagnostic[] }
  ).diagnostics)
    byFile.set(filename, [...(byFile.get(filename) ?? []), help ?? ""]);
  return byFile;
}

describe.each([
  ["baseImports", baseImports],
  ["commonImports", commonImports],
])("zustand in %s", (label, options) => {
  const reports = lint(label, options);

  it.each(reported)("reports %s", (name) => {
    expect(reports.get(caseFile(name))).toEqual([
      stringContaining("Effect Atom"),
    ]);
  });

  it.each(passed)("passes %s", (name) => {
    expect(reports.get(caseFile(name))).toBeUndefined();
  });
});
