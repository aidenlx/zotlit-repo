#!/usr/bin/env node

import { $ } from "zx";

import { getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);

const TYPES = ["exports", "types", "enumMembers"] as const;
type IssueType = (typeof TYPES)[number];
type Finding = { name: string; namespace?: string; line?: number };
type Row = { file: string } & Partial<Record<IssueType, Finding[]>>;

const stdout = (
  await $({
    cwd: root,
    quiet: true,
  })`pnpm exec knip --reporter json --no-exit-code --no-progress --no-config-hints`
).stdout;
const reportLine = stdout
  .split("\n")
  .findLast((line) => line.startsWith('{"issues":'));
if (!reportLine) throw new Error(`knip printed no report:\n${stdout}`);
const rows = (JSON.parse(reportLine) as { issues: Row[] }).issues;

const unused = rows.flatMap((row) =>
  TYPES.flatMap((type) =>
    (row[type] ?? []).map((symbol) => {
      const name = symbol.namespace
        ? `${symbol.namespace}.${symbol.name}`
        : symbol.name;
      return `${type}  ${row.file}:${symbol.line}  ${name}`;
    }),
  ),
);

if (unused.length > 0) {
  console.error(
    [
      "These have no reader. Remove each, or read it. A symbol kept for a reader outside the code needs an exception in knip.config.ts, with its reason in docs/adr/0109-lint-and-test-tooling-enforces-repository-boundaries.md:",
      ...unused.map((line) => `  ${line}`),
    ].join("\n"),
  );
  process.exitCode = 1;
}
