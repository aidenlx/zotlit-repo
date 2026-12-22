/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import { query } from "@zotlit/sqlite";

export const clearPageIndex = query<{ textID: number }, never>(
  "delete from pageIndex where rowid in (select pageID from pageUnit where textID = ?)",
  ["textID"],
);

export const clearPages = query<{ textID: number }, never>(
  "delete from pageUnit where textID = ?",
  ["textID"],
);

export const clearParts = query<{ textID: number }, never>(
  "delete from pdfTextPart where textID = ?",
  ["textID"],
);

export const expireRules = query<void, never>(
  "update pdfText set rules = 0",
  [],
);

export type FileTextRow = { textID: number };
export const fileText = query<{ source: string; itemID: number }, FileTextRow>(
  "select textID from pdfFile where source = ? and itemID = ?",
  ["source", "itemID"],
);

export type FilesOfRow = {
  itemID: number;
  libraryID: number;
  key: string;
  size: number;
  modified: number;
  version: number;
  textPages: number;
};
export const filesOf = query<{ source: string }, FilesOfRow>(
  "select f.itemID, f.libraryID, f.key, f.size, f.modified, t.version, t.textPages\nfrom pdfFile as f cross join pdfText as t on t.textID = f.textID\nwhere f.source = ?",
  ["source"],
);

export type FilesWithPagesRow = {
  place: number;
  itemID: number;
  libraryID: number;
  key: string;
  pageIndex: number;
};
export const filesWithPages = query<
  { pageIDs: string; source: string },
  FilesWithPagesRow
>(
  "select ifnull(cast(p.key as integer), 0) as place, f.itemID, f.libraryID, f.key, u.pageIndex\nfrom json_each(?) as p cross join pageUnit as u on u.pageID = p.value\ncross join pdfFile as f on f.textID = u.textID and f.source = ?\norder by p.key, f.itemID",
  ["pageIDs", "source"],
);

export type ForgetFilesRow = { textID: number };
export const forgetFiles = query<
  { source: string; itemIDs: string },
  ForgetFilesRow
>(
  "delete from pdfFile\nwhere source = ? and itemID in (select value from json_each(?))\nreturning textID",
  ["source", "itemIDs"],
);

export const forgetText = query<{ textID: number }, never>(
  "delete from pdfText where textID = ?",
  ["textID"],
);

export const indexPage = query<{ pageID: number; text: string }, never>(
  "insert into pageIndex (rowid, text) values (cast(? as integer), cast(? as text))",
  ["pageID", "text"],
);

export const keepRules = query<{ rules: number; textID: number }, never>(
  "update pdfText set rules = ? where textID = ?",
  ["rules", "textID"],
);

export type PageRanksRow = { pageID: number; rank: number };
export const pageRanks = query<{ match: string; limit: number }, PageRanksRow>(
  "select rowid as pageID, bm25(pageIndex) as rank from pageIndex\nwhere pageIndex match ? order by rank limit ?",
  ["match", "limit"],
);

export type PageRanksInRow = { pageID: number; rank: number };
export const pageRanksIn = query<
  { spans: string; match: string },
  PageRanksInRow
>(
  "select i.rowid as pageID, bm25(pageIndex) as rank\nfrom json_each(?) as s cross join pageIndex as i\nwhere pageIndex match ? and i.rowid between s.value ->> 0 and s.value ->> 1",
  ["spans", "match"],
);

export type PageSpansRow = { first: number; last: number };
export const pageSpans = query<
  { source: string; itemIDs: string },
  PageSpansRow
>(
  "select min(u.pageID) as first, max(u.pageID) as last\nfrom pdfFile as f cross join pageUnit as u on u.textID = f.textID\nwhere f.source = ? and f.itemID in (select value from json_each(?))\ngroup by f.textID",
  ["source", "itemIDs"],
);

export type PagesAtRow = {
  place: number;
  textID: number;
  pageIndex: number;
  printed: string | null;
  other: string | null;
  furniture: string;
  pageCount: number;
  nextPrinted: string | null;
  nextOther: string | null;
  nextFurniture: string | null;
};
export const pagesAt = query<{ pages: string; source: string }, PagesAtRow>(
  "select ifnull(cast(p.key as integer), 0) as place, f.textID, u.pageIndex, u.printed, u.other, u.furniture, t.pageCount,\n  n.printed as nextPrinted, n.other as nextOther, n.furniture as nextFurniture\nfrom json_each(?) as p\ncross join pdfFile as f on f.source = ? and f.itemID = p.value ->> 0\ncross join pdfText as t on t.textID = f.textID\ncross join pageUnit as u on u.textID = f.textID and u.pageIndex = p.value ->> 1\nleft join pageUnit as n on n.textID = f.textID and n.pageIndex = u.pageIndex + 1",
  ["pages", "source"],
);

export type PartsAtRow = { textID: number; part: number; data: Uint8Array };
export const partsAt = query<{ parts: string }, PartsAtRow>(
  "select textID, part, cast(data as blob) as data from pdfTextPart\nwhere (textID, part) in (select value ->> 0, value ->> 1 from json_each(?))",
  ["parts"],
);

export type PartsOfRow = { data: Uint8Array };
export const partsOf = query<{ textID: number }, PartsOfRow>(
  "select cast(data as blob) as data from pdfTextPart where textID = ? order by part",
  ["textID"],
);

export type PdfTextMetaRow = { value: number };
export const pdfTextMeta = query<{ key: string }, PdfTextMetaRow>(
  "select value from pdfTextMeta where key = ?",
  ["key"],
);

export type RulesOfRow = { rules: number };
export const rulesOf = query<{ textID: number }, RulesOfRow>(
  "select rules from pdfText where textID = ?",
  ["textID"],
);

export type StoreTablesRow = { count: number };
export const storeTables = query<void, StoreTablesRow>(
  "select count(*) as count from sqlite_master where type = 'table' and name = 'pdfTextMeta'",
  [],
);

export type TextByHashRow = {
  textID: number;
  version: number;
  pageCount: number;
  textPages: number;
};
export const textByHash = query<{ md5: string }, TextByHashRow>(
  "select textID, version, pageCount, textPages from pdfText where md5 = ?",
  ["md5"],
);

export type TextWithOldRulesRow = { textID: number };
export const textWithOldRules = query<{ rules: number }, TextWithOldRulesRow>(
  "select textID from pdfText where rules >= 0 and rules < ? limit 1",
  ["rules"],
);

export type UnusedTextsRow = { textID: number };
export const unusedTexts = query<{ textIDs: string }, UnusedTextsRow>(
  "select t.textID from json_each(?) as j cross join pdfText as t on t.textID = j.value\nwhere not exists (select 1 from pdfFile as f where f.textID = t.textID)",
  ["textIDs"],
);

export const writeFile = query<
  {
    source: string;
    itemID: number;
    libraryID: number;
    key: string;
    size: number;
    modified: number;
    textID: number;
  },
  never
>(
  "insert or replace into pdfFile (source, itemID, libraryID, key, size, modified, textID)\nvalues (?, ?, ?, ?, ?, ?, ?)",
  ["source", "itemID", "libraryID", "key", "size", "modified", "textID"],
);

export type WritePageRow = { pageID: number };
export const writePage = query<
  {
    textID: number;
    pageIndex: number;
    printed: string | null;
    other: string | null;
    furniture: string;
  },
  WritePageRow
>(
  "insert or ignore into pageUnit (textID, pageIndex, printed, other, furniture)\nvalues (?, ?, ?, ?, ?)\nreturning pageID",
  ["textID", "pageIndex", "printed", "other", "furniture"],
);

export const writePart = query<
  { textID: number; part: number; data: Uint8Array },
  never
>("insert into pdfTextPart (textID, part, data) values (?, ?, ?)", [
  "textID",
  "part",
  "data",
]);

export const writePdfTextMeta = query<{ key: string; value: number }, never>(
  "insert or replace into pdfTextMeta (key, value) values (?, ?)",
  ["key", "value"],
);

export type WriteTextRow = { textID: number };
export const writeText = query<
  { md5: string; version: number; pageCount: number; textPages: number },
  WriteTextRow
>(
  "insert into pdfText (md5, version, pageCount, textPages, rules)\nvalues (?, ?, ?, ?, 0)\non conflict (md5) do update set version = excluded.version, pageCount = excluded.pageCount,\n  textPages = excluded.textPages, rules = 0\nreturning textID",
  ["md5", "version", "pageCount", "textPages"],
);
