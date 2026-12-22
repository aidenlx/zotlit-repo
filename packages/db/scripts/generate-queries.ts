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

import { PAGE_INDEX_DDL, PDF_TEXT_DDL } from "../src/pdf-text/ddl.ts";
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

/** The Search Tokenizer is a native library; the names and types are the same without it. */
const withoutTokenizer = (statement: string) =>
  statement.replace("tokenize = 'zotlit'", "tokenize = 'unicode61'");

const SEARCH = [
  ...TABLE_DDL,
  ...KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  ...UNIT_DDL,
].map(withoutTokenizer);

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
  "pdf-text": () =>
    layoutFile(
      "pdf-text",
      new DatabaseSync(":memory:"),
      [...PDF_TEXT_DDL, ...PAGE_INDEX_DDL].map(withoutTokenizer),
    ),
};

const EVERY_LAYOUT = ["zotero-9", "replica", "zotero-10"] as const;

const DIRECTORIES: Readonly<Record<string, readonly (keyof typeof LAYOUTS)[]>> =
  {
    "src/queries/sql": EVERY_LAYOUT,
    "src/item-query/sql": EVERY_LAYOUT,
    "src/search/sql": EVERY_LAYOUT,
    "src/pdf-text/sql": ["pdf-text"],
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

const MESSAGE_START = regex("^(?=\\S+\\.sql:\\d)", "mu");
const SCAN_LINE = regex("^-- @scan (?<table>\\w+): ", "gmu");

/** Zotero's vocabularies, one row for each Library, and the state of an index or a sync. */
const TABLES_NOT_GROWING_WITH_ITEMS = new Set([
  "baseFieldMappingsCombined",
  "creatorTypes",
  "fieldsCombined",
  "groups",
  "itemIndexMeta",
  "itemIndexSource",
  "itemTypes",
  "itemTypesCombined",
  "libraries",
  "pdfTextMeta",
  "replicaSyncLibraries",
  "unitIndexMeta",
]);

/**
 * The tables that `sql` reads from one end to the other. The compiled program gives
 * the table, where a query plan gives an alias. After an indexed `max`, a `Goto`
 * leaves the loop before the step to a second row; a left join has one that goes back.
 */
function fullReads(database: DatabaseSync, sql: string): string[] {
  const program = database.prepare(`explain ${sql}`).all() as {
    opcode: string;
    p1: number;
    p2: number;
  }[];
  const starts = new Set<number>();
  const full = new Set<number>();
  for (const [at, { opcode, p1 }] of program.entries()) {
    if (opcode === "Rewind" || opcode === "Last") starts.add(p1);
    const before = program[at - 1];
    const leaves = before?.opcode === "Goto" && before.p2 > at;
    const steps = opcode === "Next" || opcode === "Prev";
    if (opcode === "Count" || (steps && starts.has(p1) && !leaves))
      full.add(p1);
  }
  const tableAt = database.prepare(
    "select tbl_name as name from sqlite_schema where rootpage = ?",
  );
  return program
    .filter(
      ({ opcode, p1 }) =>
        (opcode === "OpenRead" || opcode === "OpenWrite") && full.has(p1),
    )
    .flatMap(({ p2 }) => tableAt.all(p2) as { name: string }[])
    .map(({ name }) => name);
}

const errors: string[] = [];
const scans = new Set<string>();

function reylo(directory: string, layout: string, args: readonly string[]) {
  const { status, stderr } = spawnSync(
    join(root, "node_modules/.bin/reylo"),
    args,
    { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28 },
  );
  if (status !== 0)
    errors.push(
      ...stderr
        .split(MESSAGE_START)
        .filter((message) => !message.includes(": warning: ")),
      `${directory}: a statement does not fit the layout ${layout}`,
    );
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
  for (const layout of layouts) {
    using database = new DatabaseSync(files[layout]!, { readOnly: true });
    for (const file of sources)
      for (const table of fullReads(
        database,
        readFileSync(join(root, file), "utf8"),
      ))
        if (!TABLES_NOT_GROWING_WITH_ITEMS.has(table))
          scans.add(`${file} ${table}`);
  }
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
