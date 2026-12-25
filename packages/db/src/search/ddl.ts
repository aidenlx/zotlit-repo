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

const mergeSettings = (segments: number): readonly string[] => [
  setting("unitIndex", "automerge", segments),
  setting("unitEnds", "automerge", segments),
];

const unitSettings = (kib: number, segments: number): readonly string[] => [
  pendingKiB("unitIndex", kib),
  pendingKiB("unitEnds", kib),
  ...mergeSettings(segments),
];

// A step of the unit build writes more terms than a sync. By default, FTS5 merges 4
// segments at a time, so it writes each term again many times. Measured for a build
// of 100,000 papers:
// - Pending terms: with 512 KiB, it takes 18 % more instructions on the SQLite
//   Engine. With 1.25 MiB, it takes 2 % fewer there and 4 % fewer in Node, but the
//   memory peak of the SQLite Engine is 0.55 MiB higher.
// - Merge: with 8 segments, it takes 14 % more instructions on the SQLite Engine and
//   8 % more in Node. With 32, it takes about the same, but the first sync of 5,000
//   papers takes 5 s in place of 2 s on the SQLite Engine and 4 s in place of 2 s in
//   Node.
export const UNIT_BUILD_SETTINGS = unitSettings(1024, 16);

// A build of 100,000 papers leaves 14 to 16 large segments, about 48,000 pages, on
// one level of unitEnds. A sync that merges at 16 segments soon starts the merge of
// that level: a sync of 5,000 papers after the build takes 11 to 12 s with 16, and
// about 2 s with 32 or 64.
export const UNIT_SYNC_SETTINGS = unitSettings(TABLE_PENDING_KIB, 32);

// FTS5 merges in proportion to the pages that it writes, and it counts each deleted
// row as a written page. A sync of 128 annotations writes about 32 pages of unitEnds,
// but counts as 160 to 288. With `automerge` 0, FTS5 does not count the deleted rows.
// This matters where a build ends in the middle of a large merge, which the next syncs
// go on with. Measured there, for 80 syncs of 128 annotations: 1.2 s in place of 6.5 s
// on the SQLite Engine (114,000 papers), 0.8 s in place of 1.6 s in Node (104,000).
export const UNIT_MERGE_OFF_SETTINGS = mergeSettings(0);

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
  ...UNIT_SYNC_SETTINGS,
  // At `crisismerge` segments on one level, FTS5 merges all of them in one
  // statement. Keep the value well above the `automerge` of a sync, so that FTS5
  // merges in small parts first. Measured on the SQLite Engine after a build of
  // 100,000 papers: with the default of 16, one sync of 128 annotations took 4 s in
  // one run and 21 s in another. With 32, 3 of 400 syncs took 0.1 to 0.2 s. With 64
  // or 100, no sync took more than 0.05 s.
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
