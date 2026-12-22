/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import { query } from "@zotlit/sqlite";

export const clearPageIndex = query<{ pageIDs: string }, never>(
  "delete from pageIndex where rowid in (select value from json_each(?))",
  ["pageIDs"],
);

export type ClearPagesRow = { pageID: number };
export const clearPages = query<
  { textID: number; below: number; limit: number },
  ClearPagesRow
>(
  "delete from pageUnit where pageID in (\n  select pageID from pageUnit where textID = ? and rules < ? limit ?)\nreturning pageID",
  ["textID", "below", "limit"],
);

export const clearParts = query<{ textID: number }, never>(
  "delete from pdfTextPart where textID = ?",
  ["textID"],
);

export const expireRules = query<void, never>(
  "update pdfText set rules = 0",
  [],
);

export type ExpireUnusedTextRow = { textID: number };
export const expireUnusedText = query<{ textID: number }, ExpireUnusedTextRow>(
  "update pdfText set rules = 0\nwhere textID = ? and not exists (select 1 from pdfFile as f where f.textID = ?)\nreturning textID",
  ["textID", "textID"],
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

export const forgetFiles = query<{ source: string; itemIDs: string }, never>(
  "delete from pdfFile\nwhere source = ? and itemID in (select value from json_each(?))",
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
  { match: string; source: string; itemIDs: string; limit: number },
  PageRanksInRow
>(
  "select i.rowid as pageID, bm25(pageIndex) as rank from pageIndex as i\nwhere i.pageIndex match ? and +i.rowid in (\n  select u.pageID from pdfFile as f cross join pageUnit as u on u.textID = f.textID\n  where f.source = ? and f.itemID in (select value from json_each(?)))\norder by rank limit ?",
  ["match", "source", "itemIDs", "limit"],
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
export const unusedTexts = query<void, UnusedTextsRow>(
  "select textID from pdfText as t\nwhere not exists (select 1 from pdfFile as f where f.textID = t.textID)",
  [],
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
    rules: number;
    printed: string | null;
    other: string | null;
    furniture: string;
  },
  WritePageRow
>(
  "insert or ignore into pageUnit (textID, pageIndex, rules, printed, other, furniture)\nvalues (?, ?, ?, ?, ?, ?)\nreturning pageID",
  ["textID", "pageIndex", "rules", "printed", "other", "furniture"],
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
