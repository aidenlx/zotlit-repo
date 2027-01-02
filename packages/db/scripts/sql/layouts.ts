import { existsSync, globSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { readSqlFile } from "@zotlit/config/sql-module";
import { openLayoutDatabase } from "@zotlit/db-testing/scenario";

import {
  CLOUD_HOLDER_DDL,
  PAGE_INDEX_DDL,
  PDF_TEXT_DDL,
} from "../../src/pdf-text/ddl.ts";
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
import { cacheFile, writeCacheFile } from "./cache.ts";

/** The Search Tokenizer is a native library; the names and types are the same without it. */
const withoutTokenizer = (statement: string) =>
  statement.replace(/tokenize = 'zotlit[^']*'/u, "tokenize = 'unicode61'");

const SEARCH = [
  ...TABLE_DDL,
  ...KEY_INDEX_DDL,
  LOCAL_INDEX_SOURCE_DDL,
  ...UNIT_DDL,
].map(withoutTokenizer);

const VIEWS = globSync(join(import.meta.dirname, "../../src/views/*.sql")).map(
  (file) =>
    `create view ${basename(file, ".sql")} as ${readSqlFile(file).text}`,
);

const ITEM_LAYOUT = [...SEARCH, ...VIEWS];

const LAYOUTS = {
  "zotero-9": () => ({
    sqlite: openLayoutDatabase("lowest"),
    ddl: ITEM_LAYOUT,
  }),
  replica: () => ({
    sqlite: new DatabaseSync(":memory:"),
    ddl: [
      ...REPLICA_TABLE_DDL,
      ...REPLICA_INDEX_DDL,
      ...SYNC_DDL,
      ...BUILD_DDL,
      ...BUILD_ACTIVITY_DDL,
      ...ITEM_LAYOUT,
    ],
  }),
  "zotero-10": () => ({
    sqlite: openLayoutDatabase("highest"),
    ddl: ITEM_LAYOUT,
  }),
  "pdf-text": () => ({
    sqlite: new DatabaseSync(":memory:"),
    ddl: [...PDF_TEXT_DDL, ...PAGE_INDEX_DDL, CLOUD_HOLDER_DDL].map(
      withoutTokenizer,
    ),
  }),
};

type LayoutName = keyof typeof LAYOUTS;
export interface Layout {
  readonly name: LayoutName;
  readonly file: string;
}

/** The last layout gives the types: it has the columns that an older one lacks. */
const EVERY_LAYOUT = ["zotero-9", "replica", "zotero-10"] as const;

const built = new Map<LayoutName, Layout>();

export function layoutsOf(file: string): Layout[] {
  const names = file.includes("/src/pdf-text/")
    ? (["pdf-text"] as const)
    : file.includes("/src/replica/")
      ? (["replica"] as const)
      : EVERY_LAYOUT;
  return names.map((name) => built.getOrInsertComputed(name, build));
}

function build(name: LayoutName): Layout {
  const layout = { name, file: cacheFile(`${name}.sqlite`) };
  if (existsSync(layout.file)) return layout;
  const { sqlite, ddl } = LAYOUTS[name]();
  using database = sqlite;
  for (const statement of ddl) database.exec(statement);
  writeCacheFile(`${name}.sqlite`, (draft) =>
    database.prepare("vacuum into ?").run(draft),
  );
  return layout;
}
