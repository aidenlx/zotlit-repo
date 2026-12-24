import {
  PAPER_INSIDE,
  TEXT_INSIDE,
  UNIT_PREFIX_LENGTHS,
} from "./unit-limits.ts";

/** `detail = none` keeps no column and no position, so the table has one column and answers no phrase. */
export const endsTable = (name: string, least: number): string =>
  `create virtual table ${name} using fts5(
    text, tokenize = 'zotlit ends ${least}', detail = none, content = '', contentless_delete = 1)`;

const setting = (table: string, name: string, value: number): string =>
  `insert into ${table} (${table}, rank) values ('${name}', ${value})`;

// FTS5 holds up to 1 MiB of a transaction's terms in each table by default; a
// large sync would take that much of the search budget of the SQLite Engine.
const SYNC_PENDING_KIB = 128;

const pendingKiB = (table: string, kib: number): string =>
  setting(table, "hashsize", kib * 1024);

const unitPending = (kib: number): readonly string[] => [
  pendingKiB("unitIndex", kib),
  pendingKiB("unitEnds", kib),
];

export const UNIT_SYNC_PENDING = unitPending(SYNC_PENDING_KIB);
export const UNIT_BUILD_PENDING = unitPending(1280);

// Most of the time of a unit build is the merge of FTS5 segments. The default
// merges 4 segments at a time, so it writes each term again many times.
// `crisismerge` stays above `automerge`: at that number of segments, FTS5
// merges all of them in one statement, which stops the engine for seconds.
const mergeSettings = (table: string): readonly string[] => [
  setting(table, "automerge", 16),
  setting(table, "crisismerge", 100),
];

export const SEARCH_TABLE_DDL: readonly string[] = [
  `create virtual table itemIndex using fts5(
    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')`,
  endsTable("itemEnds", PAPER_INSIDE),
  pendingKiB("itemEnds", SYNC_PENDING_KIB),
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

export const KEY_INDEXES = {
  itemIndexItemKeys: "(key)",
  itemIndexCitationKeys: "(citationKey)",
  itemIndexModified: "(modified desc, key)",
  itemIndexActivity: "(activity desc, key, libraryID)",
} as const;

export const KEY_INDEX_DDL: readonly string[] = Object.entries(KEY_INDEXES).map(
  ([name, columns]) =>
    `create index if not exists ${name} on itemIndexItems ${columns}`,
);

export const TABLE_DDL: readonly string[] = [
  ...SEARCH_TABLE_DDL,
  `create table itemIndexPending (itemID integer primary key)`,
];

export const LOCAL_INDEX_SOURCE_DDL =
  "create table itemIndexSource (key text primary key, value text not null) without rowid";

export const UNIT_DDL: readonly string[] = [
  `create virtual table unitIndex using fts5(
    text, comment, abstract, note, tokenize = 'zotlit', content = '', contentless_delete = 1,
    prefix = '${UNIT_PREFIX_LENGTHS.join(" ")}')`,
  endsTable("unitEnds", TEXT_INSIDE),
  ...UNIT_SYNC_PENDING,
  ...mergeSettings("unitIndex"),
  ...mergeSettings("unitEnds"),
  `create table unitIndexUnits (
    unitID integer primary key autoincrement,
    kind text not null,
    itemID integer not null,
    parentItemID integer not null,
    libraryID integer not null,
    key text not null)`,
  `create index unitIndexUnitItems on unitIndexUnits (itemID)`,
  `create table unitIndexMeta (
    key text primary key,
    value integer not null) without rowid`,
];
