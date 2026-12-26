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
    primary key (textID, part))`,
  `create table pdfFile (
    sourceID text not null,
    itemID integer not null,
    libraryID integer not null,
    key text not null,
    size integer not null,
    modifiedMs integer not null,
    textID integer not null,
    -- The MATCH_RULES that wrote the citations of the file. 0: match it again.
    matched integer not null default 0,
    -- The item IDs of the papers that the text belonged to at that match.
    papers text not null default '[]',
    primary key (sourceID, itemID)) without rowid`,
  `create index pdfFileTexts on pdfFile (textID)`,
  `create table pdfSource (
    sourceID text primary key,
    usedMs integer not null) without rowid`,
  `create table pdfCitation (
    sourceID text not null,
    itemID integer not null,
    citedItemID integer not null,
    via text not null,
    pageIndex integer not null,
    start integer not null,
    end integer not null,
    primary key (sourceID, citedItemID, itemID)) without rowid`,
  `create index pdfCitationCiting on pdfCitation (sourceID, itemID)`,
  // Item 0 has the hash of all other rows of the source, only while they are of one library state.
  `create table pdfCitableItem (
    sourceID text not null,
    itemID integer not null,
    hash integer not null,
    primary key (sourceID, itemID)) without rowid`,
  `create table pdfTextMeta (
    key text primary key,
    value integer not null) without rowid`,
];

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
    tokenizer integer not null,
    printed text,
    fallback text,
    lines text not null)`,
  `create index pageUnitPlaces on pageUnit (pageID, textID, pageIndex)`,
  `create unique index pageUnitPages on pageUnit (textID, pageIndex)`,
  `create index pageUnitTokenizers on pageUnit (tokenizer)`,
];

export const CLOUD_HOLDER_DDL = `create table if not exists cloudPdfHolder (
    libraryType text not null,
    libraryID integer not null,
    key text not null,
    md5 text not null,
    primary key (libraryType, libraryID, key)) without rowid`;
