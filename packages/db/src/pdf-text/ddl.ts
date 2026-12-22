import { UNIT_PREFIX_LENGTHS } from "#search/unit-limits.ts";

/** The tables of the PDF Text store: a file of its own, for each library and vault of the device. */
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
    source text not null,
    itemID integer not null,
    libraryID integer not null,
    key text not null,
    size integer not null,
    modified integer not null,
    textID integer not null,
    primary key (source, itemID)) without rowid`,
  `create index pdfFileTexts on pdfFile (textID)`,
  `create table pdfTextMeta (
    key text primary key,
    value integer not null) without rowid`,
];

export const PAGE_INDEX_DDL: readonly string[] = [
  `create virtual table pageIndex using fts5(
    text, tokenize = 'zotlit', content = '', contentless_delete = 1,
    prefix = '${UNIT_PREFIX_LENGTHS.join(" ")}')`,
  `create table pageUnit (
    pageID integer primary key autoincrement,
    textID integer not null,
    pageIndex integer not null,
    rules integer not null,
    printed text,
    other text,
    furniture text not null)`,
  `create unique index pageUnitPages on pageUnit (textID, pageIndex)`,
];
