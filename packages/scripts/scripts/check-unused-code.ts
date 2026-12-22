#!/usr/bin/env node

import { matchesGlob } from "node:path";
import { $ } from "zx";

import { getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);

const TYPES = ["exports", "types", "enumMembers"] as const;
type IssueType = (typeof TYPES)[number];
type Finding = { name: string; namespace?: string; line?: number };
type Row = { file: string; files?: { name: string }[] } & Partial<
  Record<IssueType, Finding[]>
>;

const SOURCE_STYLESHEETS = "{apps,packages}/*/src/**/*.css";

// The packages where a test is no reader of an export.
const PRODUCT_READ_PACKAGES = ["packages/db", "packages/sqlite"] as const;

async function knip(args: readonly string[] = []): Promise<Row[]> {
  const { stdout } = await $({
    cwd: root,
    quiet: true,
  })`pnpm exec knip --reporter json --no-exit-code --no-progress --no-config-hints ${args}`;
  const reportLine = stdout
    .split("\n")
    .findLast((line) => line.startsWith('{"issues":'));
  if (!reportLine) throw new Error(`knip printed no report:\n${stdout}`);
  return (JSON.parse(reportLine) as { issues: Row[] }).issues;
}

const symbolsOf = (rows: readonly Row[]) =>
  rows.flatMap((row) =>
    TYPES.flatMap((type) =>
      (row[type] ?? []).map((symbol) => {
        const name = symbol.namespace
          ? `${symbol.namespace}.${symbol.name}`
          : symbol.name;
        return {
          id: `${row.file} ${symbol.name}`,
          text: `${type}  ${row.file}:${symbol.line}  ${name}`,
        };
      }),
    ),
  );

const [rows, productRows, hidden] = await Promise.all([
  knip(),
  knip([
    "--production",
    ...PRODUCT_READ_PACKAGES.flatMap((path) => ["--workspace", path]),
  ]),
  // knip leaves an export with one of these tags out of its report.
  $({
    cwd: root,
    quiet: true,
    nothrow: true,
  })`git grep --untracked -nE ${"@(internal|public|beta|alias)([^[:alnum:]_/-]|$)"} -- ${PRODUCT_READ_PACKAGES.map((path) => `${path}/src/*.ts`)}`,
]);

const noReader = symbolsOf(rows);
const reported = new Set(noReader.map(({ id }) => id));
if (hidden.exitCode !== 0 && hidden.exitCode !== 1)
  throw new Error(`git grep failed:\n${hidden.stderr}`);

const report = (heading: string, lines: readonly string[]) => {
  if (lines.length === 0) return;
  console.error([heading, ...lines.map((line) => `  ${line}`)].join("\n"));
  process.exitCode = 1;
};

report(
  "These have no reader. Remove each, or read it. A symbol kept for a reader outside the code needs an exception in knip.config.ts, with a comment that gives the reason:",
  [
    ...rows
      .flatMap((row) => row.files ?? [])
      .filter((entry) => matchesGlob(entry.name, SOURCE_STYLESHEETS))
      .map((entry) => `file  ${entry.name}`),
    ...noReader.map(({ text }) => text),
  ],
);
report(
  "Only tests or fixtures read these. Delete each with its tests and its .sql file, and test through the function that product code calls. When product code reads it inside its own package, remove only the line of the index file: a test of the package imports the module, and a test of another package imports @zotlit/db/__fixtures__/internals:",
  symbolsOf(productRows)
    .filter(({ id }) => !reported.has(id))
    .map(({ text }) => text),
);
report(
  "knip skips an export with one of these tags, so no check finds its readers. Remove the tag:",
  hidden.stdout.split("\n").filter(Boolean),
);
