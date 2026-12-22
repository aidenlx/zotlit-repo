import type { ZoteroDatabase } from "#client/database.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";

const SEARCH_FIELD_WEIGHTS = [2.5, 2.5, 2, 1.5, 1] as const;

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

const TIES = sql.raw("d.modified desc, d.key, l.key");

const searchRows = (rows: readonly SearchRow[]): SearchRow[] =>
  rows.map((row) => ({
    itemID: Number(row.itemID),
    libraryID: Number(row.libraryID),
    key: row.key,
  }));

const rowsOf = (db: ZoteroDatabase, query: SQL): SearchRow[] =>
  searchRows(db.all<SearchRow>(query));

export function searchByZoteroKey(
  db: ZoteroDatabase,
  key: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from itemIndexItems as d ${requested(libraryIDs)}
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
    sql`select d.itemID, d.libraryID, d.key from itemIndexItems as d ${requested(libraryIDs)}
      where d.citationKey >= zot_fold(${prefix})
        and d.citationKey < zot_fold(${prefix}) || ${TOP}
      order by length(d.citationKey), ${TIES} limit ${limit}`,
  );
}

const BM25 = sql.raw(`bm25(itemIndex, ${SEARCH_FIELD_WEIGHTS.join(", ")})`);

export function searchRanked(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from itemIndex as s
      join itemIndexItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
      where itemIndex match ${match}
      order by ${BM25}, ${TIES}
      limit ${limit}`,
  );
}

export interface RankWindow extends SearchScope {
  readonly window: number;
}

interface WindowRow extends SearchRow {
  readonly modified: string;
  readonly place: number;
  readonly score: number;
}

type WindowMatch = WindowRow | { readonly place: null; readonly score: number };

const byRank = (a: WindowRow, b: WindowRow) => {
  if (a.score !== b.score) return a.score - b.score;
  if (a.modified !== b.modified) return a.modified < b.modified ? 1 : -1;
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return Number(a.place) - Number(b.place);
};

export function searchRankedWindow(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit, window }: RankWindow,
): SearchRow[] | null {
  const ranked = db.all<WindowMatch>(
    sql`select d.itemID, d.libraryID, d.key, d.modified, l.key as place, t.score
      from (select rowid, ${BM25} as score from itemIndex
        where itemIndex match ${match}
        order by score limit ${window}) as t
      left join itemIndexItems as d on d.itemID = t.rowid
      left join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = d.libraryID`,
  );
  const rows = ranked
    .filter((row) => row.place !== null)
    .toSorted(byRank)
    .slice(0, limit);
  if (ranked.length >= window) {
    const edge = Math.max(...ranked.map((row) => row.score));
    const last = rows.at(-1);
    if (rows.length < limit || last === undefined || last.score >= edge)
      return null;
  }
  return searchRows(rows);
}

export interface ItemRank {
  readonly itemID: number;
  readonly rank: number;
}

export interface ItemWindowRanks {
  readonly more: boolean;
  readonly ranks: readonly ItemRank[];
}

export interface ItemWindowRow extends SearchRow {
  readonly score: number;
}

export function itemWindowRanks(
  db: ZoteroDatabase,
  {
    match,
    window,
    below = Number.MAX_SAFE_INTEGER,
  }: {
    readonly match: string;
    readonly window: number;
    readonly below?: number | undefined;
  },
): ItemWindowRanks {
  const rows = db.all<ItemRank>(
    sql`select rowid as itemID, ${BM25} as rank from itemIndex
      where itemIndex match ${match} and rowid < ${below}
      order by rowid desc limit ${window + 1}`,
  );
  return {
    more: rows.length > window,
    ranks: rows.slice(0, window).map(({ itemID, rank }) => ({
      itemID: Number(itemID),
      rank,
    })),
  };
}

/** The matches among the papers. The + has the reason that unitSetRanks gives. */
export function itemSetRanks(
  db: ZoteroDatabase,
  {
    match,
    itemIDs,
  }: { readonly match: string; readonly itemIDs: readonly number[] },
): ItemRank[] {
  return db
    .all<ItemRank>(
      sql`select rowid as itemID, ${BM25} as rank from itemIndex
        where itemIndex match ${match}
          and +rowid in (select value from json_each(${JSON.stringify(itemIDs)}))`,
    )
    .map(({ itemID, rank }) => ({ itemID: Number(itemID), rank }));
}

/** The papers whose creators have each word of one of the names, in any order; null when a name has no word, or when more than `limit` papers of all the Libraries match. */
export function papersWithCreators(
  db: ZoteroDatabase,
  {
    names,
    libraryID,
    limit,
  }: {
    readonly names: readonly (readonly SearchToken[])[];
    readonly libraryID: number;
    readonly limit: number;
  },
): number[] | null {
  if (names.length === 0 || names.some((words) => words.length === 0))
    return null;
  const match = names
    .map((words) => `(${words.map(([word]) => `"${word}"`).join(" AND ")})`)
    .join(" OR ");
  const rows = db.all<{ itemID: number; libraryID: number }>(
    sql`select d.itemID, d.libraryID
      from (select rowid from itemIndex where itemIndex match ${`creators : (${match})`} limit ${limit + 1}) as s
      cross join itemIndexItems as d on d.itemID = s.rowid`,
  );
  return rows.length > limit
    ? null
    : rows.flatMap((row) =>
        Number(row.libraryID) === libraryID ? [Number(row.itemID)] : [],
      );
}

export function itemWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
    hit,
  }: {
    readonly ranks: readonly ItemRank[];
    readonly libraryIDs: readonly number[];
    readonly hit: HitCondition | null;
  },
): ItemWindowRow[] {
  const rankOf = new Map(ranks.map(({ itemID, rank }) => [itemID, rank]));
  return db
    .all<SearchRow>(
      sql`select d.itemID, d.libraryID, d.key
        from json_each(${JSON.stringify(ranks.map(({ itemID }) => itemID))}) as r
        cross join itemIndexItems as d on d.itemID = r.value
        cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = d.libraryID
        where ${hitHolds(hit, { unit: sql`d.itemID`, attachment: null, paper: sql`d.itemID`, color: null })}`,
    )
    .map((row) => ({
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
      key: row.key,
      score: -rankOf.get(Number(row.itemID))!,
    }));
}

export function searchNewest(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return rowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key from itemIndex as s
      join itemIndexItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
      where itemIndex match ${match}
      order by ${TIES} limit ${limit}`,
  );
}

export interface NewestPosition {
  readonly modified: string;
  readonly key: string;
}

export interface NewestWindow {
  readonly sparse?: number;
  readonly libraryIDs: readonly number[];
  readonly limit: number;
  readonly after: NewestPosition | null;
  readonly window: number;
}

export interface NewestWindowRows {
  readonly rows: SearchRow[];
  readonly next: NewestPosition | null;
}

const afterPosition = (after: NewestPosition | null, row: string) =>
  after === null
    ? sql`1`
    : sql`${sql.raw(row)}.modified <= ${after.modified}
      and (${sql.raw(row)}.modified < ${after.modified} or ${sql.raw(row)}.key > ${after.key})`;

export function searchNewestWindow(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit, after, window, sparse }: NewestWindow,
): NewestWindowRows {
  const edgeLimit =
    sparse === undefined
      ? sql`1`
      : sql`exists (select 1 from itemIndex where itemIndex match ${match} limit 1 offset ${sparse})`;
  const page = db.all<SearchRow | (NewestPosition & { itemID: null })>(
    sql`with edge as (
        select e.modified, e.key from itemIndexItems as e indexed by itemIndexModified
        where ${afterPosition(after, "e")}
        order by e.modified desc, e.key limit ${edgeLimit} offset ${window - 1}
      ), hits as (
        select d.itemID, d.libraryID, d.key, d.modified, l.key as place
        from itemIndex as s join itemIndexItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
        where itemIndex match ${match} and ${afterPosition(after, "d")}
          and (not exists (select 1 from edge) or +s.rowid in (
            select c.itemID from edge as e cross join itemIndexItems as c indexed by itemIndexModified
            where ${afterPosition(after, "c")} and c.modified >= e.modified
              and (c.modified > e.modified or c.key <= e.key)
          ))
        order by ${TIES} limit ${limit}
      )
      select itemID, libraryID, key, modified, place from hits
      union all select null, null, key, modified, null from edge
      order by modified desc, key, place`,
  );
  const edge = page.find((row) => row.itemID === null);
  return {
    rows: searchRows(page.filter((row) => row.itemID !== null)),
    next:
      edge === undefined ? null : { modified: edge.modified, key: edge.key },
  };
}

export interface RecentRow extends SearchRow {
  readonly lastActivity: number | null;
}

const recentRowsOf = (db: ZoteroDatabase, query: SQL): RecentRow[] =>
  db.all<RecentRow>(query).map((row) => ({
    itemID: Number(row.itemID),
    libraryID: Number(row.libraryID),
    key: row.key,
    lastActivity: row.lastActivity === null ? null : Number(row.lastActivity),
  }));

export function searchRecent(
  db: ZoteroDatabase,
  { libraryIDs, limit }: SearchScope,
): RecentRow[] {
  return recentRowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key, d.activity as lastActivity
      from itemIndexItems as d
      where d.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
      order by d.activity desc, d.key limit ${limit}`,
  );
}

export function searchRecentByKey(
  db: ZoteroDatabase,
  keys: readonly { readonly libraryID: number; readonly key: string }[],
): RecentRow[] {
  if (keys.length === 0) return [];
  return recentRowsOf(
    db,
    sql`select d.itemID, d.libraryID, d.key, d.activity as lastActivity
      from json_each(${JSON.stringify(keys.map(({ libraryID, key }) => [libraryID, key]))}) as j
        join itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0`,
  );
}

interface LibraryGroup {
  readonly libraryID: number;
  readonly groupID: number;
}

export function searchLibraryGroups(db: ZoteroDatabase): LibraryGroup[] {
  return db
    .all<LibraryGroup>(sql`select libraryID, groupID from groups`)
    .map((row) => ({
      libraryID: Number(row.libraryID),
      groupID: Number(row.groupID),
    }));
}

export type SearchToken = readonly [term: string, start: number, end: number];

export function searchTokens(db: ZoteroDatabase, text: string): SearchToken[] {
  const row = db.get<{ tokens: string }>(
    sql`select zot_tokens(${text}) as tokens`,
  );
  return JSON.parse(row?.tokens ?? "[]") as SearchToken[];
}

const quotedTerm = (term: SQL) =>
  sql`'"' || replace(${term}, '"', '""') || '"'`;

const inScope = (libraryIDs: readonly number[], match: SQL) =>
  sql`exists (select 1 from itemIndex as s
      join itemIndexItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
      where itemIndex match ${match})`;

export function hasTermWithPrefix(
  db: ZoteroDatabase,
  prefix: string,
  libraryIDs: readonly number[],
): boolean {
  return (
    Number(
      db.get<{ found: number }>(
        sql`select ${inScope(libraryIDs, sql`${quotedTerm(sql`${prefix}`)} || '*'`)} as found`,
      )?.found,
    ) === 1
  );
}

interface SlipLookup extends SearchScope {
  readonly term: string;
  readonly edits: number;
}

export function nearTerms(
  db: ZoteroDatabase,
  { term, edits, libraryIDs, limit }: SlipLookup,
): string[] {
  const first = String.fromCodePoint(term.codePointAt(0)!);
  const next = String.fromCodePoint(term.codePointAt(0)! + 1);
  const length = Array.from(term).length;
  return db
    .all<{ term: string }>(
      sql`select term from (
          select term, min(zot_distance(term, ${term}, ${edits}), zot_distance(substr(term, 1, ${length}), ${term}, ${edits})) as e
          from itemIndexTerms
          where term >= ${first} and term < ${next} and length(term) >= ${length - edits} and e <= ${edits}) as c
        where ${inScope(libraryIDs, quotedTerm(sql`c.term`))}
        order by e, length(term), term limit ${limit}`,
    )
    .map((row) => row.term);
}

export type MatchRanges = [number, number][];

export type MatchedField =
  | "shortTitle"
  | "creators"
  | "venue"
  | "year"
  | "citationKey";

export interface FieldMatch {
  readonly field: MatchedField;
  readonly text: string;
  readonly ranges: MatchRanges;
}

export interface SearchHighlights {
  readonly title: MatchRanges;
  readonly fields: FieldMatch[];
}

const INDEXED_MATCH_FIELDS = [
  "shortTitle",
  "creators",
  "venue",
  "year",
] as const;

export function searchHighlights(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
  words: readonly string[],
): Map<number, SearchHighlights> {
  if (itemIDs.length === 0 || words.length === 0) return new Map();
  const query = words.join(" ");
  return new Map(
    db
      .all<
        { itemID: number; title: string } & Record<
          (typeof INDEXED_MATCH_FIELDS)[number],
          string | null
        > &
          Record<`${(typeof INDEXED_MATCH_FIELDS)[number]}Ranges`, string>
      >(
        sql`select j.value as itemID, zot_highlight(s.title, ${query}) as title,
          s.shortTitle, zot_highlight(s.shortTitle, ${query}) as shortTitleRanges,
          s.creators, zot_highlight(s.creators, ${query}) as creatorsRanges,
          s.venue, zot_highlight(s.venue, ${query}) as venueRanges,
          s.year, zot_highlight(s.year, ${query}) as yearRanges
          from json_each(${JSON.stringify(itemIDs)}) as j join itemIndex as s on s.rowid = j.value`,
      )
      .map((row) => [
        Number(row.itemID),
        {
          title: JSON.parse(row.title) as MatchRanges,
          fields: INDEXED_MATCH_FIELDS.flatMap((field): FieldMatch[] => {
            const text = row[field];
            const ranges = JSON.parse(row[`${field}Ranges`]) as MatchRanges;
            return text && ranges.length > 0 ? [{ field, text, ranges }] : [];
          }),
        },
      ]),
  );
}
