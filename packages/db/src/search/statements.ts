import type { ZoteroDatabase } from "#client/database.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { zoteroActivity } from "#queries/index-items.ts";

export const SEARCH_FIELD_WEIGHTS = [2.5, 2.5, 2, 1.5, 1] as const;

export interface SearchRow {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
}

export interface SearchScope {
  readonly libraryIDs: readonly number[];
  readonly limit: number;
}

const requested = (libraryIDs: readonly number[]) =>
  sql`join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = d.libraryID`;

const TIES = sql.raw("d.modified desc, l.key, d.itemID");

const rowsOf = (db: ZoteroDatabase, query: SQL): SearchRow[] =>
  db.all<SearchRow>(query).map((row) => ({
    itemID: Number(row.itemID),
    libraryID: Number(row.libraryID),
    key: row.key,
  }));

export function searchByZoteroKey(
  db: ZoteroDatabase,
  key: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from replicaSearchItems as d ${requested(libraryIDs)}
      where d.key = ${key}
      order by ${TIES} limit ${limit}`,
  );
}

const TOP = "\u{10FFFF}";

export function searchByCitationKeyPrefix(
  db: ZoteroDatabase,
  prefix: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from replicaSearchItems as d ${requested(libraryIDs)}
      where d.citationKey >= zot_fold(${prefix})
        and d.citationKey < zot_fold(${prefix}) || ${TOP}
      order by length(d.citationKey), ${TIES} limit ${limit}`,
  );
}

export function searchRanked(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from replicaSearch as s
      join replicaSearchItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
      where replicaSearch match ${match}
      order by bm25(replicaSearch, ${sql.raw(SEARCH_FIELD_WEIGHTS.join(", "))}), ${TIES}
      limit ${limit}`,
  );
}

export function searchNewest(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from replicaSearchItems as d ${requested(libraryIDs)}
      where d.itemID in (select rowid from replicaSearch where replicaSearch match ${match})
      order by ${TIES} limit ${limit}`,
  );
}

export function searchRecent(
  db: ZoteroDatabase,
  { libraryIDs, limit }: SearchScope,
): number[] {
  return db
    .all<{ itemID: number }>(
      sql`select d.itemID from replicaSearchItems as d join items on items.itemID = d.itemID
        ${requested(libraryIDs)}
        order by ${zoteroActivity} desc nulls last, d.key limit ${limit}`,
    )
    .map((row) => Number(row.itemID));
}

export function searchItemIDsByKey(
  db: ZoteroDatabase,
  keys: readonly { readonly libraryID: number; readonly key: string }[],
): number[] {
  if (keys.length === 0) return [];
  return db
    .all<{ itemID: number }>(
      sql`select d.itemID from json_each(${JSON.stringify(keys.map(({ libraryID, key }) => [libraryID, key]))}) as j
        join replicaSearchItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0`,
    )
    .map((row) => Number(row.itemID));
}

export type SearchToken = readonly [term: string, start: number, end: number];

export function searchTokens(db: ZoteroDatabase, text: string): SearchToken[] {
  const row = db.get<{ tokens: string }>(
    sql`select zot_tokens(${text}) as tokens`,
  );
  return JSON.parse(row?.tokens ?? "[]") as SearchToken[];
}

export function hasTermWithPrefix(db: ZoteroDatabase, prefix: string): boolean {
  return (
    db.get(
      sql`select 1 from replicaSearchTerms where term >= ${prefix} and term < ${prefix + TOP} limit 1`,
    ) !== undefined
  );
}

export interface SlipLookup {
  readonly term: string;
  readonly edits: number;
  readonly limit: number;
}

export function nearTerms(
  db: ZoteroDatabase,
  { term, edits, limit }: SlipLookup,
): string[] {
  const first = String.fromCodePoint(term.codePointAt(0)!);
  const next = String.fromCodePoint(term.codePointAt(0)! + 1);
  const length = Array.from(term).length;
  return db
    .all<{ term: string }>(
      sql`select term, min(zot_distance(term, ${term}, ${edits}), zot_distance(substr(term, 1, ${length}), ${term}, ${edits})) as e
        from replicaSearchTerms
        where term >= ${first} and term < ${next} and length(term) >= ${length - edits} and e <= ${edits}
        order by e, length(term), term limit ${limit}`,
    )
    .map((row) => row.term);
}

export function titleHighlights(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
  words: readonly string[],
): Map<number, [number, number][]> {
  if (itemIDs.length === 0 || words.length === 0) return new Map();
  return new Map(
    db
      .all<{ itemID: number; ranges: string }>(
        sql`select j.value as itemID, zot_highlight(s.title, ${words.join(" ")}) as ranges
          from json_each(${JSON.stringify(itemIDs)}) as j join replicaSearch as s on s.rowid = j.value`,
      )
      .map((row) => [
        Number(row.itemID),
        JSON.parse(row.ranges) as [number, number][],
      ]),
  );
}
