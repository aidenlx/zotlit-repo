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
const TABLE_PENDING_KIB = 128;

const pendingKiB = (table: string, kib: number): string =>
  setting(table, "hashsize", kib * 1024);

const unitMerge = (segments: number): readonly string[] => [
  setting("unitIndex", "automerge", segments),
  setting("unitEnds", "automerge", segments),
];

const unitWrites = (kib: number, segments: number): readonly string[] => [
  pendingKiB("unitIndex", kib),
  pendingKiB("unitEnds", kib),
  ...unitMerge(segments),
];

// A step of the unit build writes more terms than a sync. Measured at 100,000
// papers, with 512 items a step and no ends of abstracts: 1.25 MiB takes 1 % fewer
// instructions than 1 MiB on the SQLite Engine and 5 % fewer in Node, but 0.55 MiB
// more memory at the peak of the SQLite Engine.
// By default, FTS5 merges 4 segments at a time, so it writes each term again many
// times. Measured on the SQLite Engine at 100,000 papers, with 512 items a step and
// 1.25 MiB, for the full index and a sync of 5,000 papers: 8 takes 11 % more
// instructions than 16. 32 takes 2 % fewer, but the build leaves 126 segments in
// place of 44.
export const UNIT_BUILD_STATEMENTS = unitWrites(1024, 16);

// A build of 100,000 papers leaves 11 to 16 large segments, about 48,000 pages, on
// one level of unitEnds. A sync that merges at 16 segments soon starts the merge of
// that level. Measured in Node after a build with 512 items a step: a sync of 5,000
// papers takes 12 to 13 s with 16, and 2 to 3 s with 32 or 64.
export const UNIT_SYNC_STATEMENTS = unitWrites(TABLE_PENDING_KIB, 32);

// FTS5 merges 64 pages a level for each 64 pages that it writes. It counts each
// deleted row as a written page, or as two while a merge has the row in its input and
// its output: a sync of 128 annotations writes about 32 pages of unitEnds, but counts
// as 160 to 288. With `automerge` 0, FTS5 does not count the deleted rows. Measured in
// Node after a build of 100,000 papers with 512 items a step: a sync of 5,000 papers
// takes about 2 s in place of 3 s.
export const UNIT_DELETE_STATEMENTS = unitMerge(0);

export const SEARCH_TABLE_DDL: readonly string[] = [
  `create virtual table itemIndex using fts5(
    title, shortTitle, creators, venue, year, tokenize = 'zotlit', prefix = '1 2')`,
  endsTable("itemEnds", PAPER_INSIDE),
  pendingKiB("itemEnds", TABLE_PENDING_KIB),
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
  ...UNIT_SYNC_STATEMENTS,
  // At `crisismerge` segments on one level, FTS5 merges all of them in one
  // statement. Measured on the SQLite Engine at 100,000 papers, with 512 items a step,
  // no ends of abstracts and `automerge` 16 for a sync too: with the default of 16,
  // the longest build step took 1.4 to 2.0 s and the longest sync of 128 annotations
  // 0.2 to 0.3 s. With 32 or 64, they took 0.4 to 0.8 s and less than 0.1 s. Keep the
  // value above the `automerge` of a sync, so that FTS5 merges in small parts first.
  setting("unitIndex", "crisismerge", 100),
  setting("unitEnds", "crisismerge", 100),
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
