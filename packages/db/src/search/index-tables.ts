import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { createUnitIndex } from "./units.ts";

const SEARCH_INDEX_VERSION = 1;

const SEARCH_INDEX_TABLES = [
  "itemIndex",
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

const SEARCH_TABLE_DDL: readonly string[] = [
  `create virtual table itemIndex using fts5(
    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')`,
  `create virtual table itemIndexTerms using fts5vocab(itemIndex, row)`,
  `create table itemIndexItems (
    itemID integer primary key,
    libraryID integer not null,
    key text not null,
    citationKey text not null,
    modified text not null,
    activity integer)`,
  `create table itemIndexMeta (
    key text primary key,
    value integer not null) without rowid`,
];

const SEARCH_KEY_DDL: readonly string[] = [
  `create index if not exists itemIndexItemKeys on itemIndexItems (key)`,
  `create index if not exists itemIndexCitationKeys on itemIndexItems (citationKey)`,
  `create index if not exists itemIndexModified on itemIndexItems (modified desc, key)`,
];

export const SEARCH_ACTIVITY_DDL = `create index if not exists itemIndexActivity on itemIndexItems (activity desc, key, libraryID)`;

export const REPLICA_SEARCH_INDEX_DDL: readonly string[] = [
  ...SEARCH_KEY_DDL,
  SEARCH_ACTIVITY_DDL,
];

const TABLE_DDL: readonly string[] = [
  ...SEARCH_TABLE_DDL,
  ...SEARCH_KEY_DDL,
  `create table itemIndexPending (itemID integer primary key)`,
];

function storedVersions(db: ZoteroDatabase): Map<string, number> {
  const present = db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'itemIndexMeta'`,
  );
  if (present === undefined) return new Map();
  return new Map(
    db
      .all<{ key: string; value: number }>(
        sql`select key, value from itemIndexMeta`,
      )
      .map((row) => [row.key, Number(row.value)]),
  );
}

function dropIndex(db: ZoteroDatabase): void {
  for (const table of [...SEARCH_INDEX_TABLES].reverse())
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
}

export function isSearchIndexCurrent(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): boolean {
  const stored = storedVersions(db);
  return (
    stored.get("index") === SEARCH_INDEX_VERSION &&
    stored.get("tokenizer") === tokenizerVersion
  );
}

function recordVersions(db: ZoteroDatabase, tokenizerVersion: number): void {
  db.run(
    sql`insert into itemIndexMeta (key, value)
      values ('index', ${SEARCH_INDEX_VERSION}), ('tokenizer', ${tokenizerVersion})`,
  );
}

export type ReplicaItemIndex = "current" | "queued" | "stale";

export function storedReplicaItemIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): ReplicaItemIndex {
  const row = db.get<{ current: number; queued: number }>(
    sql`select coalesce((select value from itemIndexMeta where key = 'index') = ${SEARCH_INDEX_VERSION}
        and (select value from itemIndexMeta where key = 'tokenizer') = ${tokenizerVersion}, 0) as current,
      exists (select 1 from sqlite_master where type = 'table' and name = 'itemIndexPending') as queued`,
  )!;
  if (Number(row.current) !== 1) return "stale";
  return Number(row.queued) === 1 ? "queued" : "current";
}

export function createSearchIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  dropIndex(db);
  for (const statement of TABLE_DDL) db.run(sql.raw(statement));
  recordVersions(db, tokenizerVersion);
  createUnitIndex(db, tokenizerVersion);
}

export function createReplicaSearchTables(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  for (const statement of SEARCH_TABLE_DDL) db.run(sql.raw(statement));
  recordVersions(db, tokenizerVersion);
  createUnitIndex(db, tokenizerVersion);
}

const REPLICA_KEY_INDEXES = [
  "itemIndexActivity",
  "itemIndexItemKeys",
  "itemIndexCitationKeys",
  "itemIndexModified",
] as const;

export function dropReplicaItemKeyIndex(db: ZoteroDatabase): boolean {
  const present = db.get<{ name: string }>(
    sql`select name from sqlite_master where type = 'index'
      and name in (${sql.join(
        REPLICA_KEY_INDEXES.map((name) => sql`${name}`),
        sql`, `,
      )}) limit 1`,
  );
  if (present === undefined) return false;
  db.run(sql`drop index ${sql.identifier(present.name)}`);
  return true;
}

export function emptyReplicaItemTexts(db: ZoteroDatabase): void {
  db.run(sql`drop table itemIndex`);
  db.run(sql.raw(SEARCH_TABLE_DDL[0]!));
}

export function createQueuedReplicaItemIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): void {
  dropIndex(db);
  for (const statement of [...TABLE_DDL, SEARCH_ACTIVITY_DDL])
    db.run(sql.raw(statement));
  recordVersions(db, tokenizerVersion);
}

export function searchIndexPending(db: ZoteroDatabase): boolean {
  return db.get(sql`select 1 from itemIndexPending limit 1`) !== undefined;
}

const SORT_CACHE_KIB = 1024;

export function finishSearchIndex(db: ZoteroDatabase): void {
  if (
    searchIndexPending(db) ||
    db.get(
      sql`select 1 from sqlite_master where type = 'index' and name = 'itemIndexActivity'`,
    ) !== undefined
  )
    return;
  const cache = Number(
    db.get<{ cache_size: number }>(sql`pragma cache_size`)?.cache_size,
  );
  db.run(sql.raw(`pragma cache_size = -${SORT_CACHE_KIB}`));
  try {
    db.run(sql.raw(SEARCH_ACTIVITY_DDL));
  } finally {
    db.run(sql.raw(`pragma cache_size = ${cache}`));
  }
}
