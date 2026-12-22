#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { globSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { regex } from "@zotlit/config/regex";
import { openLayoutDatabase } from "@zotlit/db-testing/scenario";

import { REPLICA_INDEX_DDL, REPLICA_TABLE_DDL } from "../src/replica/schema.ts";
import {
  BUILD_ACTIVITY_DDL,
  BUILD_DDL,
  SYNC_DDL,
} from "../src/replica/sync-tables.ts";
import {
  KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  TABLE_DDL,
  UNIT_DDL,
} from "../src/search/ddl.ts";

const root = join(import.meta.dirname, "..");
using cache = mkdtempDisposableSync(join(tmpdir(), "zotlit-layouts-"));
const { directory: only } = await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/db generate:queries")
  .command("$0 [directory]", "Generate the typed query modules.")
  .positional("directory", {
    type: "string",
    describe: "one directory of src, such as item-query",
  })
  .strict()
  .version(false)
  .parse();

const SEARCH = [
  ...TABLE_DDL,
  ...KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  ...UNIT_DDL,
].map((statement) =>
  // The Search Tokenizer is a native library; the names and types are the same without it.
  statement.replace("tokenize = 'zotlit'", "tokenize = 'unicode61'"),
);

/** The last layout of a list gives the types: it has the columns that an older one lacks. */
const LAYOUTS = {
  "zotero-9": () =>
    layoutFile("zotero-9", openLayoutDatabase("lowest"), SEARCH),
  replica: () =>
    layoutFile("replica", new DatabaseSync(":memory:"), [
      ...REPLICA_TABLE_DDL,
      ...REPLICA_INDEX_DDL,
      ...SYNC_DDL,
      ...BUILD_DDL,
      ...BUILD_ACTIVITY_DDL,
      ...SEARCH,
    ]),
  "zotero-10": () =>
    layoutFile("zotero-10", openLayoutDatabase("highest"), SEARCH),
};

const EVERY_LAYOUT = ["zotero-9", "replica", "zotero-10"] as const;

const DIRECTORIES: Readonly<Record<string, readonly (keyof typeof LAYOUTS)[]>> =
  {
    "src/queries/sql": EVERY_LAYOUT,
    "src/item-query/sql": EVERY_LAYOUT,
    "src/search/sql": EVERY_LAYOUT,
    "src/replica/sql": ["replica"],
  };

function layoutFile(
  name: string,
  sqlite: DatabaseSync,
  statements: readonly string[],
): string {
  using database = sqlite;
  for (const statement of statements) database.exec(statement);
  const file = join(cache.path, `${name}.sqlite`);
  database.prepare("vacuum into ?").run(file);
  return file;
}

const files = Object.fromEntries(
  Object.entries(LAYOUTS).map(([name, build]) => [name, build()]),
);

const WARNING = regex(
  " warning: SQLite reads every row of (?<table>\\w+)",
  "u",
);
const SCAN_LINE = regex("^-- @scan (?<table>\\w+): ", "gmu");

/** Their size does not follow the number of items: the field names, and one row for each Library. */
const SMALL_TABLES = new Set(["fieldsCombined", "libraries"]);

const errors: string[] = [];
const scans = new Set<string>();

function reylo(directory: string, layout: string, args: readonly string[]) {
  const { status, stderr } = spawnSync(
    join(root, "node_modules/.bin/reylo"),
    args,
    { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28 },
  );
  for (const line of stderr.split("\n")) {
    const table = WARNING.exec(line)?.groups.table;
    if (table) {
      if (!SMALL_TABLES.has(table)) scans.add(`${line.split(":")[0]} ${table}`);
    } else if (status !== 0 || line.includes(": warning: ")) errors.push(line);
  }
  if (status !== 0)
    errors.push(`${directory}: a statement does not fit the layout ${layout}`);
  return status === 0;
}

for (const [directory, layouts] of Object.entries(DIRECTORIES)) {
  if (only !== undefined && directory !== `src/${only}/sql`) continue;
  const sources = globSync(`${directory}/*.sql`, { cwd: root });
  if (sources.length === 0) continue;
  const fits = layouts.every((layout, index) => {
    const url = ["--url", `sqlite:${files[layout]}`];
    return reylo(
      directory,
      layout,
      index === layouts.length - 1
        ? [
            "generate",
            directory,
            ...url,
            "--",
            "node",
            "scripts/query-module.ts",
          ]
        : ["analyze", directory, ...url],
    );
  });
  if (!fits) continue;
  for (const file of sources)
    for (const { groups } of readFileSync(join(root, file), "utf8").matchAll(
      SCAN_LINE,
    )) {
      const table = groups!["table"]!;
      if (!scans.delete(`${file} ${table}`))
        errors.push(
          `${file}: @scan names ${table}, but no layout reads all of it. Remove the line.`,
        );
    }
}
for (const scan of scans) {
  const [file, table] = scan.split(" ");
  errors.push(
    `${file}: on one of the layouts SQLite reads every row of ${table}, which grows with the library. Start at an indexed column (packages/db/policies/query-authoring.md), or add "-- @scan ${table}: <why one full read is right here>".`,
  );
}
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
