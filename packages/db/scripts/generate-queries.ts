#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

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

let failed = false;
for (const [directory, layouts] of Object.entries(DIRECTORIES)) {
  if (only !== undefined && directory !== `src/${only}/sql`) continue;
  if (globSync(join(root, directory, "*.sql")).length === 0) continue;
  for (const [index, layout] of layouts.entries()) {
    const url = `sqlite:${files[layout]}`;
    const last = index === layouts.length - 1;
    try {
      execFileSync(
        join(root, "node_modules/.bin/reylo"),
        last
          ? [
              "generate",
              directory,
              "--url",
              url,
              "--",
              "node",
              "scripts/query-module.ts",
            ]
          : ["analyze", directory, "--url", url],
        {
          cwd: root,
          stdio: ["ignore", last ? "inherit" : "ignore", "inherit"],
        },
      );
    } catch {
      console.error(
        `${directory}: a statement does not fit the layout ${layout}`,
      );
      failed = true;
      break;
    }
  }
}
if (failed) process.exitCode = 1;
