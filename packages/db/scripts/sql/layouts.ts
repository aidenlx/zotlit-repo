import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openLayoutDatabase } from "@zotlit/db-testing/scenario";

import {
  REPLICA_INDEX_DDL,
  REPLICA_TABLE_DDL,
} from "../../src/replica/schema.ts";
import {
  BUILD_ACTIVITY_DDL,
  BUILD_DDL,
  SYNC_DDL,
} from "../../src/replica/sync-tables.ts";
import {
  KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  TABLE_DDL,
  UNIT_DDL,
} from "../../src/search/ddl.ts";

const SEARCH = [
  ...TABLE_DDL,
  ...KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  ...UNIT_DDL,
].map((statement) =>
  // The Search Tokenizer is a native library; the names and types are the same without it.
  statement.replace("tokenize = 'zotlit'", "tokenize = 'unicode61'"),
);

const LAYOUTS = {
  "zotero-9": () => ({ sqlite: openLayoutDatabase("lowest"), ddl: SEARCH }),
  replica: () => ({
    sqlite: new DatabaseSync(":memory:"),
    ddl: [
      ...REPLICA_TABLE_DDL,
      ...REPLICA_INDEX_DDL,
      ...SYNC_DDL,
      ...BUILD_DDL,
      ...BUILD_ACTIVITY_DDL,
      ...SEARCH,
    ],
  }),
  "zotero-10": () => ({ sqlite: openLayoutDatabase("highest"), ddl: SEARCH }),
};

type LayoutName = keyof typeof LAYOUTS;
export interface Layout {
  readonly name: LayoutName;
  readonly file: string;
}

/** The last layout gives the types: it has the columns that an older one lacks. */
const EVERY_LAYOUT = ["zotero-9", "replica", "zotero-10"] as const;

let directory: string | undefined;
const built = new Map<LayoutName, Layout>();

/** The layouts that the statement of a `.sql` file runs on. Each is built one time, and goes with the process. */
export function layoutsOf(file: string): Layout[] {
  const names = file.includes("/src/replica/")
    ? (["replica"] as const)
    : EVERY_LAYOUT;
  return names.map((name) => built.getOrInsertComputed(name, build));
}

function build(name: LayoutName): Layout {
  if (directory === undefined) {
    const made = mkdtempSync(join(tmpdir(), "zotlit-layouts-"));
    directory = made;
    process.on("exit", () => rmSync(made, { recursive: true }));
  }
  const { sqlite, ddl } = LAYOUTS[name]();
  using database = sqlite;
  for (const statement of ddl) database.exec(statement);
  const file = join(directory, `${name}.sqlite`);
  database.prepare("vacuum into ?").run(file);
  return { name, file };
}
