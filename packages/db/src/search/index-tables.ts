import type { ZoteroDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import {
  KEY_INDEX_DDL,
  KEY_INDEXES,
  SEARCH_TABLE_DDL,
  TABLE_DDL,
} from "./ddl.ts";
import { itemIndexMeta } from "./sql/itemIndexMeta.sql";
import { itemKeyIndexes } from "./sql/itemKeyIndexes.sql";
import { replicaItemIndexState } from "./sql/replicaItemIndexState.sql";
import { tablePresent } from "./sql/tablePresent.sql";
import { writeItemIndexMeta } from "./sql/writeItemIndexMeta.sql";
import { hasShapeOf } from "./table-shape.ts";
import { PAPER_TEXTS } from "./text-index.ts";
import { createUnitIndex } from "./units.ts";

const SEARCH_INDEX_VERSION = 1;

const SEARCH_INDEX_TABLES = [
  PAPER_TEXTS.words,
  PAPER_TEXTS.ends,
  "itemIndexTerms",
  "itemIndexItems",
  "itemIndexPending",
  "itemIndexMeta",
] as const;

export interface SearchSizes {
  readonly cacheKiB: number;
  readonly batchRows: number;
  readonly changeRows: number;
  readonly slipTerms: number;
}

export function searchSizes(budgetMiB: number): SearchSizes {
  return {
    cacheKiB: Math.max(1024, Math.floor((budgetMiB * 1024) / 2)),
    batchRows: Math.max(200, Math.min(5000, budgetMiB * 40)),
    changeRows: Math.max(50, Math.min(1250, budgetMiB * 10)),
    slipTerms: 8,
  };
}

export const hasTable = (db: ZoteroDatabase, name: string): boolean =>
  db.get(tablePresent({ name })) !== undefined;

function dropIndex(db: ZoteroDatabase): void {
  for (const table of [...SEARCH_INDEX_TABLES].reverse())
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
}

export function isSearchIndexCurrent(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  if (!hasTable(db, "itemIndexMeta")) return false;
  const stored = new Map(
    db.all(itemIndexMeta()).map(({ key, value }) => [key, value]),
  );
  return (
    stored.get("index") === SEARCH_INDEX_VERSION &&
    stored.get("tokenizer") === tokenizerVersion &&
    hasShapeOf(db, TABLE_DDL)
  );
}

export function writeItemIndexValues(
  db: ZoteroDatabase,
  values: Readonly<Record<string, number>>,
): void {
  db.run(writeItemIndexMeta({ values: JSON.stringify(values) }));
}

function recordVersions(db: ZoteroDatabase, tokenizerVersion: number): void {
  writeItemIndexValues(db, {
    index: SEARCH_INDEX_VERSION,
    tokenizer: tokenizerVersion,
  });
}

export type ReplicaItemIndex = "current" | "queued" | "stale";

export function storedReplicaItemIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): ReplicaItemIndex {
  const row = db.get(
    replicaItemIndexState({
      version: SEARCH_INDEX_VERSION,
      tokenizer: tokenizerVersion,
    }),
  )!;
  if (row.current !== 1 || !hasShapeOf(db, SEARCH_TABLE_DDL)) return "stale";
  return row.queued === 1 ? "queued" : "current";
}

export function createSearchIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  dropIndex(db);
  for (const statement of TABLE_DDL) db.run(statement);
  recordVersions(db, tokenizerVersion);
  createUnitIndex(db, tokenizerVersion);
}

export function createReplicaSearchTables(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  for (const statement of SEARCH_TABLE_DDL) db.run(statement);
  recordVersions(db, tokenizerVersion);
  createUnitIndex(db, tokenizerVersion);
}

const presentKeyIndexes = (db: ZoteroDatabase) =>
  db.all(itemKeyIndexes()).map(({ name }) => name!);

export function dropReplicaItemKeyIndex(db: ZoteroDatabase): boolean {
  const present = presentKeyIndexes(db).find((name) => name in KEY_INDEXES);
  if (present === undefined) return false;
  db.run(sql`drop index ${sql.identifier(present)}`);
  return true;
}

/** The first step of a new Item Index: without this table, a sync writes only the word index until the build makes both again. */
export function dropReplicaItemEnds(db: ZoteroDatabase): boolean {
  if (!hasTable(db, PAPER_TEXTS.ends)) return false;
  db.run(sql`drop table ${sql.identifier(PAPER_TEXTS.ends)}`);
  return true;
}

export function emptyReplicaItemTexts(db: ZoteroDatabase): void {
  db.run("drop table itemIndex");
  db.run(SEARCH_TABLE_DDL[0]!);
}

export function createQueuedReplicaItemIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  dropIndex(db);
  for (const statement of [...TABLE_DDL, ...KEY_INDEX_DDL]) db.run(statement);
  recordVersions(db, tokenizerVersion);
}

const SORT_CACHE_KIB = 1024;

const missingKeyIndex = (db: ZoteroDatabase): number => {
  const present = new Set(presentKeyIndexes(db));
  return Object.keys(KEY_INDEXES).findIndex((name) => !present.has(name));
};

export const hasKeyIndexes = (db: ZoteroDatabase): boolean =>
  missingKeyIndex(db) === -1;

export function createMissingKeyIndex(db: ZoteroDatabase): boolean {
  const missing = missingKeyIndex(db);
  if (missing === -1) return false;
  const { cache_size } = db.get<{ cache_size: number }>("pragma cache_size")!;
  db.run(`pragma cache_size = -${SORT_CACHE_KIB}`);
  try {
    db.run(KEY_INDEX_DDL[missing]!);
  } finally {
    db.run(`pragma cache_size = ${cache_size}`);
  }
  return true;
}
