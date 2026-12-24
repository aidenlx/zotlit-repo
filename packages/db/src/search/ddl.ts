import {
  PAPER_INSIDE,
  TEXT_INSIDE,
  UNIT_PREFIX_LENGTHS,
} from "./unit-limits.ts";

/** `detail = none` keeps no column and no position, so the table has one column and answers no phrase. */
export const endsTable = (name: string, least: number): string =>
  `create virtual table ${name} using fts5(
    text, tokenize = 'zotlit ends ${least}', detail = none, content = '', contentless_delete = 1)`;

// FTS5 holds up to 1 MiB of a transaction's terms in each table by default; a
// large sync would take that much of the search budget of the SQLite Engine.
const PENDING_BYTES = 128 * 1024;

const pendingBytes = (name: string): string =>
  `insert into ${name} (${name}, rank) values ('hashsize', ${PENDING_BYTES})`;

export const SEARCH_TABLE_DDL: readonly string[] = [
  `create virtual table itemIndex using fts5(
    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')`,
  endsTable("itemEnds", PAPER_INSIDE),
  pendingBytes("itemEnds"),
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
  pendingBytes("unitIndex"),
  endsTable("unitEnds", TEXT_INSIDE),
  pendingBytes("unitEnds"),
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
