import { endsTable } from "#search/ddl.ts";
import { TEXT_INSIDE, UNIT_PREFIX_LENGTHS } from "#search/unit-limits.ts";

export const PDF_TEXT_DDL: readonly string[] = [
  `create table pdfText (
    textID integer primary key autoincrement,
    md5 text not null unique,
    version integer not null,
    pageCount integer not null,
    textPages integer not null,
    rules integer not null)`,
  `create index pdfTextRules on pdfText (rules)`,
  `create table pdfTextPart (
    textID integer not null,
    part integer not null,
    data blob not null,
    primary key (textID, part)) without rowid`,
  `create table pdfFile (
    sourceID text not null,
    itemID integer not null,
    libraryID integer not null,
    key text not null,
    size integer not null,
    modifiedMs integer not null,
    textID integer not null,
    primary key (sourceID, itemID)) without rowid`,
  `create index pdfFileTexts on pdfFile (textID)`,
  `create table pdfTextMeta (
    key text primary key,
    value integer not null) without rowid`,
];

/** A store of an earlier version of ZotLit does not have this table. */
export const PDF_SOURCE_DDL = `create table if not exists pdfSource (
  sourceID text primary key,
  usedMs integer not null) without rowid`;

export const PAGE_INDEX_DDL: readonly string[] = [
  `create virtual table pageIndex using fts5(
    text, seam, tokenize = 'zotlit', content = '', contentless_delete = 1,
    prefix = '${UNIT_PREFIX_LENGTHS.join(" ")}')`,
  endsTable("pageEnds", TEXT_INSIDE),
  `create table pageUnit (
    pageID integer primary key autoincrement,
    textID integer not null,
    pageIndex integer not null,
    rules integer not null,
    printed text,
    fallback text,
    lines text not null)`,
  `create unique index pageUnitPages on pageUnit (textID, pageIndex)`,
];
