import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

/** A word index and its ends table, which has the same row IDs. The ends table holds each word and each end of it from a least length, so that letters inside a word are the start of an entry: "dres" in "address" is the start of its end "dress". */
export interface TextIndex {
  readonly words: string;
  readonly ends: string | null;
  readonly columns: readonly string[];
  readonly endsColumns: readonly string[];
}

const PAPER_COLUMNS = ["title", "shortTitle", "creators", "venue", "year"];
const UNIT_COLUMNS = ["text", "comment", "abstract", "note"];

export const PAPER_TEXTS = {
  words: "itemIndex",
  ends: "itemEnds",
  columns: PAPER_COLUMNS,
  endsColumns: PAPER_COLUMNS,
} satisfies TextIndex;

/** For a replica that writes before its index is made again: a file of an earlier build has no ends table, and the first step of a new index drops it. That build writes each row again. */
export const PAPER_WORDS: TextIndex = { ...PAPER_TEXTS, ends: null };

/** The ends table has no abstract: at 100,000 items, the ends of the abstracts made the first build of the unit index too slow. An abstract matches by whole words and by the start of a word only. */
export const UNIT_TEXTS = {
  words: "unitIndex",
  ends: "unitEnds",
  columns: UNIT_COLUMNS,
  endsColumns: ["text", "comment", "note"],
} satisfies TextIndex;

/** The ends table has no word of the seam: it has no positions, so a word that is only on the next page would give this page. */
export const PAGE_TEXTS = {
  words: "pageIndex",
  ends: "pageEnds",
  columns: ["text", "seam"],
  endsColumns: ["text"],
} satisfies TextIndex;

/** `rows` selects the row ID and then each column of the word index. Give all rows of a step in one call: in a transaction, FTS5 flushes its pending terms before each `insert … select`, so a call for each row is slower. */
export function insertTexts(
  db: ZoteroDatabase,
  index: TextIndex,
  rows: Sql,
): void {
  const { words, ends, columns, endsColumns } = index;
  const names = sql.raw(columns.join(", "));
  db.run(sql`insert into ${sql.identifier(words)} (rowid, ${names}) ${rows}`);
  if (ends !== null)
    db.run(sql`insert into ${sql.identifier(ends)} (rowid, text)
      with texts (id, ${names}) as (${rows})
      select id, concat_ws(char(10), ${sql.raw(endsColumns.join(", "))}) from texts`);
}

/** `rowIDs` is a query in parentheses. */
export function deleteTexts(
  db: ZoteroDatabase,
  index: TextIndex,
  rowIDs: Sql,
): void {
  for (const table of [index.words, index.ends])
    if (table !== null)
      db.run(
        sql`delete from ${sql.identifier(table)} where rowid in ${rowIDs}`,
      );
}
