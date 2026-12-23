import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import { tablePresent } from "./sql/tablePresent.sql";

/** A word index and its ends table, which has the same row IDs. The ends table holds each word of the text and each end of it, so that letters inside a word are the start of one entry: "ress" is the start of "ress", an end of "address". */
export interface TextIndex {
  readonly words: string;
  readonly ends: string;
  readonly columns: readonly string[];
  /** The columns whose words are in the ends table. */
  readonly inside: readonly string[];
}

const PAPER_COLUMNS = ["title", "shortTitle", "creators", "venue", "year"];
const UNIT_COLUMNS = ["text", "comment", "abstract", "note"];

export const PAPER_TEXTS: TextIndex = {
  words: "itemIndex",
  ends: "itemEnds",
  columns: PAPER_COLUMNS,
  inside: PAPER_COLUMNS,
};

export const UNIT_TEXTS: TextIndex = {
  words: "unitIndex",
  ends: "unitEnds",
  columns: UNIT_COLUMNS,
  inside: UNIT_COLUMNS,
};

/** The ends table has no word of the seam: it has no positions, so a word that is only on the next page would give this page. */
export const PAGE_TEXTS: TextIndex = {
  words: "pageIndex",
  ends: "pageEnds",
  columns: ["text", "seam"],
  inside: ["text"],
};

/** A replica of an earlier build can take a sync before its index is made again. It has no ends table until then, and the build writes each row again. */
const hasEnds = (db: ZoteroDatabase, { ends }: TextIndex): boolean =>
  db.get(tablePresent({ name: ends })) !== undefined;

/** `rows` selects the row ID and then each column of the word index. Give all rows of a step in one call: FTS5 writes its pages to the file before each `insert … select`. */
export function insertTexts(
  db: ZoteroDatabase,
  index: TextIndex,
  rows: Sql,
): void {
  const { words, ends, columns, inside } = index;
  const names = sql.raw(columns.join(", "));
  db.run(sql`insert into ${sql.identifier(words)} (rowid, ${names}) ${rows}`);
  if (hasEnds(db, index))
    db.run(sql`insert into ${sql.identifier(ends)} (rowid, text)
      with texts (id, ${names}) as (${rows})
      select id, concat_ws(char(10), ${sql.raw(inside.join(", "))}) from texts`);
}

/** `rowIDs` is a query in parentheses. */
export function deleteTexts(
  db: ZoteroDatabase,
  index: TextIndex,
  rowIDs: Sql,
): void {
  const tables = hasEnds(db, index) ? [index.words, index.ends] : [index.words];
  for (const table of tables)
    db.run(sql`delete from ${sql.identifier(table)} where rowid in ${rowIDs}`);
}
