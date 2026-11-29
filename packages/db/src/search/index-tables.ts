import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

export const SEARCH_INDEX_VERSION = 1;

export const SEARCH_INDEX_TABLES = [
  "replicaSearch",
  "replicaSearchTerms",
  "replicaSearchItems",
  "replicaSearchPending",
  "replicaSearchMeta",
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

const TRIGGERS = [
  ["replicaSearchItemAdded", "after insert on items", "new.itemID"],
  ["replicaSearchItemChanged", "after update on items", "new.itemID"],
  ["replicaSearchItemRemoved", "after delete on items", "old.itemID"],
  ["replicaSearchTrashed", "after insert on deletedItems", "new.itemID"],
  ["replicaSearchRestored", "after delete on deletedItems", "old.itemID"],
] as const;

const TABLE_DDL: readonly string[] = [
  `create virtual table replicaSearch using fts5(
    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')`,
  `create virtual table replicaSearchTerms using fts5vocab(replicaSearch, row)`,
  `create table replicaSearchItems (
    itemID integer primary key,
    libraryID integer not null,
    key text not null,
    citationKey text not null,
    modified text not null)`,
  `create index replicaSearchItemKeys on replicaSearchItems (key)`,
  `create index replicaSearchCitationKeys on replicaSearchItems (citationKey)`,
  `create index replicaSearchModified on replicaSearchItems (modified desc, key)`,
  `create table replicaSearchPending (itemID integer primary key)`,
  `create table replicaSearchMeta (
    key text primary key,
    value integer not null) without rowid`,
];

const TRIGGER_DDL: readonly string[] = TRIGGERS.map(
  ([name, event, itemID]) =>
    `create trigger ${name} ${event} begin
        insert into replicaSearchPending (itemID) select ${itemID}
          where not exists (select 1 from replicaSearchPending where itemID = ${itemID});
      end`,
);

function storedVersions(db: ZoteroDatabase): Map<string, number> {
  const present = db.get(
    sql`select 1 from sqlite_master where type = 'table' and name = 'replicaSearchMeta'`,
  );
  if (present === undefined) return new Map();
  return new Map(
    db
      .all<{ key: string; value: number }>(
        sql`select key, value from replicaSearchMeta`,
      )
      .map((row) => [row.key, Number(row.value)]),
  );
}

function dropIndex(db: ZoteroDatabase): void {
  for (const [name] of TRIGGERS)
    db.run(sql`drop trigger if exists ${sql.identifier(name)}`);
  for (const table of [...SEARCH_INDEX_TABLES].reverse())
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
}

export type SearchIndexState = "current" | "rebuilt";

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

export function createSearchIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
  { followItems }: { readonly followItems: boolean },
): void {
  dropIndex(db);
  for (const statement of followItems
    ? [...TABLE_DDL, ...TRIGGER_DDL]
    : TABLE_DDL)
    db.run(sql.raw(statement));
  db.run(
    sql`insert into replicaSearchMeta (key, value)
      values ('index', ${SEARCH_INDEX_VERSION}), ('tokenizer', ${tokenizerVersion})`,
  );
}

export function ensureSearchIndex(
  db: ZoteroDatabase,
  tokenizerVersion: number,
): SearchIndexState {
  if (isSearchIndexCurrent(db, tokenizerVersion)) return "current";
  db.transaction((tx) => {
    createSearchIndex(tx, tokenizerVersion, { followItems: true });
    tx.run(
      sql`insert into replicaSearchPending (itemID) select itemID from items`,
    );
  });
  return "rebuilt";
}

export function hasSearchIndex(db: ZoteroDatabase): boolean {
  return storedVersions(db).has("index");
}

export function pendingSearchItems(
  db: ZoteroDatabase,
  limit: number,
): number[] {
  return db
    .all<{ itemID: number }>(
      sql`select itemID from replicaSearchPending order by itemID limit ${limit}`,
    )
    .map((row) => Number(row.itemID));
}

export function searchIndexPending(db: ZoteroDatabase): boolean {
  return db.get(sql`select 1 from replicaSearchPending limit 1`) !== undefined;
}

export interface SearchDocument {
  readonly itemID: number;
  readonly title: string;
  readonly shortTitle: string;
  readonly creators: string;
  readonly venue: string;
  readonly year: string;
  readonly citationKey: string;
}

const idList = (ids: readonly number[]) =>
  sql`(select value from json_each(${JSON.stringify(ids)}))`;

export function writeSearchDocuments(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
  documents: readonly SearchDocument[],
): void {
  if (itemIDs.length === 0) return;
  const ids = idList(itemIDs);
  db.run(sql`delete from replicaSearch where rowid in ${ids}`);
  db.run(sql`delete from replicaSearchItems where itemID in ${ids}`);
  if (documents.length > 0) {
    const rows = JSON.stringify(
      documents.map((document) => [
        document.itemID,
        document.title,
        document.shortTitle,
        document.creators,
        document.venue,
        document.year,
        document.citationKey,
      ]),
    );
    db.run(
      sql`insert into replicaSearch (rowid, title, shortTitle, creators, venue, year)
        select value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5
        from json_each(${rows})`,
    );
    db.run(
      sql`insert into replicaSearchItems (itemID, libraryID, key, citationKey, modified)
        select i.itemID, i.libraryID, i.key, zot_fold(j.value ->> 6), i.dateModified
        from json_each(${rows}) as j join items as i on i.itemID = j.value ->> 0`,
    );
  }
  db.run(sql`delete from replicaSearchPending where itemID in ${ids}`);
}
