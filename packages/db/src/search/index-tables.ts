import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

const SEARCH_INDEX_VERSION = 2;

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

type Queued = readonly [itemID: string, from: string];

const itself = (itemID: string): Queued => [itemID, ""];

const parentsOf = (itemID: string): readonly Queued[] => [
  ["n.parentItemID", `from itemNotes as n where n.itemID = ${itemID}`],
  ["a.parentItemID", `from itemAttachments as a where a.itemID = ${itemID}`],
  [
    "a.parentItemID",
    `from itemAnnotations as n join itemAttachments as a on a.itemID = n.parentItemID where n.itemID = ${itemID}`,
  ],
];

const parentOfAttachment = (attachmentID: string): Queued => [
  "a.parentItemID",
  `from itemAttachments as a where a.itemID = ${attachmentID}`,
];

const TRIGGERS: readonly (readonly [
  name: string,
  event: string,
  queued: readonly Queued[],
])[] = [
  ["itemIndexItemAdded", "after insert on items", [itself("new.itemID")]],
  ["itemIndexItemChanged", "after update on items", [itself("new.itemID")]],
  ["itemIndexItemRemoved", "after delete on items", [itself("old.itemID")]],
  [
    "itemIndexTrashed",
    "after insert on deletedItems",
    [itself("new.itemID"), ...parentsOf("new.itemID")],
  ],
  [
    "itemIndexRestored",
    "after delete on deletedItems",
    [itself("old.itemID"), ...parentsOf("old.itemID")],
  ],
  [
    "itemIndexNoteAdded",
    "after insert on itemNotes",
    [itself("new.parentItemID")],
  ],
  [
    "itemIndexNoteChanged",
    "after update on itemNotes",
    [itself("new.parentItemID"), itself("old.parentItemID")],
  ],
  [
    "itemIndexNoteRemoved",
    "after delete on itemNotes",
    [itself("old.parentItemID")],
  ],
  [
    "itemIndexAttachmentAdded",
    "after insert on itemAttachments",
    [itself("new.parentItemID")],
  ],
  [
    "itemIndexAttachmentChanged",
    `after update on itemAttachments when new.lastRead is not old.lastRead
      or new.parentItemID is not old.parentItemID or new.linkMode is not old.linkMode`,
    [itself("new.parentItemID"), itself("old.parentItemID")],
  ],
  [
    "itemIndexAttachmentRemoved",
    "after delete on itemAttachments",
    [itself("old.parentItemID")],
  ],
  [
    "itemIndexAnnotationAdded",
    "after insert on itemAnnotations",
    [parentOfAttachment("new.parentItemID")],
  ],
  [
    "itemIndexAnnotationChanged",
    "after update on itemAnnotations",
    [
      parentOfAttachment("new.parentItemID"),
      parentOfAttachment("old.parentItemID"),
    ],
  ],
  [
    "itemIndexAnnotationRemoved",
    "after delete on itemAnnotations",
    [parentOfAttachment("old.parentItemID")],
  ],
];

const TABLE_DDL: readonly string[] = [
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
  `create index itemIndexItemKeys on itemIndexItems (key)`,
  `create index itemIndexCitationKeys on itemIndexItems (citationKey)`,
  `create index itemIndexModified on itemIndexItems (modified desc, key)`,
  `create table itemIndexPending (itemID integer primary key)`,
  `create table itemIndexMeta (
    key text primary key,
    value integer not null) without rowid`,
];

const TRIGGER_DDL: readonly string[] = TRIGGERS.map(
  ([name, event, queued]) =>
    `create trigger ${name} ${event} begin
      ${queued
        .map(
          ([itemID, from]) =>
            `insert into itemIndexPending (itemID) select ${itemID} ${from === "" ? "where" : `${from} and`}
              ${itemID} is not null
              and not exists (select 1 from itemIndexPending as p where p.itemID = ${itemID});`,
        )
        .join("\n")}
    end`,
);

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
  for (const [name] of TRIGGERS)
    db.run(sql`drop trigger if exists ${sql.identifier(name)}`);
  for (const table of [...SEARCH_INDEX_TABLES].reverse())
    db.run(sql`drop table if exists ${sql.identifier(table)}`);
}

type SearchIndexState = "current" | "rebuilt";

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
    sql`insert into itemIndexMeta (key, value)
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
    tx.run(sql`insert into itemIndexPending (itemID) select itemID from items`);
  });
  return "rebuilt";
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
    db.run(
      sql`create index itemIndexActivity on itemIndexItems (activity desc, key, libraryID)`,
    );
  } finally {
    db.run(sql.raw(`pragma cache_size = ${cache}`));
  }
}
