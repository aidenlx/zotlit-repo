import type { ZoteroDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";
import { insideRows } from "./inside-rows.ts";
import { itemRanksBelow } from "./sql/itemRanksBelow.sql";
import { itemRanksIn } from "./sql/itemRanksIn.sql";
import { itemsByAdded } from "./sql/itemsByAdded.sql";
import { itemsByModified } from "./sql/itemsByModified.sql";
import { itemsByZoteroKey } from "./sql/itemsByZoteroKey.sql";
import { itemsMatching } from "./sql/itemsMatching.sql";
import { libraryGroups } from "./sql/libraryGroups.sql";
import { newestItems } from "./sql/newestItems.sql";
import { rankedItems } from "./sql/rankedItems.sql";
import type { RankedItemWindowRow } from "./sql/rankedItemWindow.sql";
import { rankedItemWindow } from "./sql/rankedItemWindow.sql";
import { recentItems } from "./sql/recentItems.sql";
import { recentItemsByKey } from "./sql/recentItemsByKey.sql";
import { tablePresent } from "./sql/tablePresent.sql";
import { termWithPrefix } from "./sql/termWithPrefix.sql";
import { PAPER_TEXTS } from "./text-index.ts";
import type { InsideMatch } from "./unit-search.ts";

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

export function searchByZoteroKey(
  db: ZoteroDatabase,
  key: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return db.all(
    itemsByZoteroKey({ libraryIDs: JSON.stringify(libraryIDs), key, limit }),
  );
}

const TOP = "\u{10FFFF}";

export interface CitationKeyRow extends SearchRow {
  /** 1 when the prefix is the whole citation key. */
  readonly whole: 0 | 1;
}

export function searchByCitationKeyPrefix(
  db: ZoteroDatabase,
  prefix: string,
  { libraryIDs, limit }: SearchScope,
): CitationKeyRow[] {
  return db.all<CitationKeyRow>(
    sql`select d.itemID, d.libraryID, d.key, d.citationKey = zot_fold(${prefix}) as whole from itemIndexItems as d ${requested(libraryIDs)}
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
  return db.all(
    rankedItems({ libraryIDs: JSON.stringify(libraryIDs), match, limit }),
  );
}

export interface RankWindow extends SearchScope {
  readonly window: number;
}

type WindowRow = {
  readonly [Column in keyof RankedItemWindowRow]: NonNullable<
    RankedItemWindowRow[Column]
  >;
};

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
  const ranked = db.all(
    rankedItemWindow({ match, window, libraryIDs: JSON.stringify(libraryIDs) }),
  );
  const rows = ranked
    .filter((row): row is WindowRow => row.place !== null)
    .toSorted(byRank)
    .slice(0, limit);
  if (ranked.length >= window) {
    const edge = Math.max(...ranked.map((row) => row.score!));
    const last = rows.at(-1);
    if (rows.length < limit || last === undefined || last.score >= edge)
      return null;
  }
  return rows.map(({ itemID, libraryID, key }) => ({ itemID, libraryID, key }));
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
  readonly modified: string;
  readonly score: number;
}

export function itemWindowRanks(
  db: ZoteroDatabase,
  {
    match,
    broad,
    window,
    below = Number.MAX_SAFE_INTEGER,
  }: {
    readonly match: string;
    readonly broad: boolean;
    readonly window: number;
    readonly below?: number | undefined;
  },
): ItemWindowRanks {
  const rows = db.all(
    itemRanksBelow({
      match,
      broad: Number(broad),
      below,
      limit: window + 1,
    }),
  ) as ItemRank[];
  return { more: rows.length > window, ranks: rows.slice(0, window) };
}

export function itemSetRanks(
  db: ZoteroDatabase,
  {
    match,
    broad,
    itemIDs,
  }: {
    readonly match: string;
    readonly broad: boolean;
    readonly itemIDs: readonly number[];
  },
): ItemRank[] {
  return db.all(
    itemRanksIn({
      match,
      broad: Number(broad),
      itemIDs: JSON.stringify(itemIDs),
    }),
  ) as ItemRank[];
}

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
  const rows = db.all(
    itemsMatching({ match: `creators : (${match})`, limit: limit + 1 }),
  );
  return rows.length > limit
    ? null
    : rows.flatMap((row) => (row.libraryID === libraryID ? [row.itemID] : []));
}

export type NewestField = "dateAdded" | "dateModified";

export const newestPapers = (
  db: ZoteroDatabase,
  { field, limit }: { readonly field: NewestField; readonly limit: number },
) =>
  db.all(
    field === "dateAdded"
      ? itemsByAdded({ limit })
      : itemsByModified({ limit }),
  );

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
    .all<Omit<ItemWindowRow, "score">>(
      sql`select d.itemID, d.libraryID, d.key, d.modified
        from json_each(${JSON.stringify(ranks.map(({ itemID }) => itemID))}) as r
        cross join itemIndexItems as d on d.itemID = r.value
        cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = d.libraryID
        where ${hitHolds(hit, { unit: sql`d.itemID`, attachment: null, paper: sql`d.itemID`, color: null })}`,
    )
    .map((row) => ({ ...row, score: -rankOf.get(row.itemID)! }));
}

export function insideItems(
  db: ZoteroDatabase,
  match: InsideMatch,
  {
    within,
    libraryIDs,
    hit,
    limit,
  }: {
    readonly within: readonly number[] | undefined;
    readonly libraryIDs: readonly number[];
    readonly hit: HitCondition | null;
    readonly limit: number;
  },
): Omit<ItemWindowRow, "score">[] {
  return db.all(
    sql`select d.itemID, d.libraryID, d.key, d.modified
      from ${insideRows(PAPER_TEXTS, match)} as e cross join itemIndexItems as d on d.itemID = e.id
      where d.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
        and ${within === undefined ? sql`1` : sql`d.itemID in (select value from json_each(${JSON.stringify(within)}))`}
        and ${hitHolds(hit, { unit: sql`d.itemID`, attachment: null, paper: sql`d.itemID`, color: null })}
      limit ${limit}`,
  );
}

export interface TitledRow extends SearchRow {
  readonly title: string;
  /** For each word, its places in the title. */
  readonly found: readonly MatchRanges[];
}

/** The newest papers of the inside hits, with the places of the words in their titles. */
export function insideTitles(
  db: ZoteroDatabase,
  match: InsideMatch,
  {
    libraryIDs,
    limit,
    words,
    inside,
  }: SearchScope & {
    readonly words: readonly string[];
    readonly inside: number;
  },
): TitledRow[] {
  return db
    .all<Omit<TitledRow, "found"> & { readonly found: string }>(
      sql`select d.itemID, d.libraryID, d.key, s.title, (
          select json_group_array(json(zot_highlight(s.title, w.value, ${inside})))
          from json_each(${JSON.stringify(words)}) as w
        ) as found
        from ${insideRows(PAPER_TEXTS, match)} as e
        cross join itemIndexItems as d on d.itemID = e.id
        cross join itemIndex as s on s.rowid = d.itemID
        where d.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
        limit ${limit}`,
    )
    .map((row) => ({ ...row, found: JSON.parse(row.found) as MatchRanges[] }));
}

/** False for a replica until it replaces the Item Index of an earlier build: that index has no ends table, or the first step of the new one drops it. */
export const hasInsideItems = (db: ZoteroDatabase): boolean =>
  db.get(tablePresent({ name: PAPER_TEXTS.ends })) !== undefined;

export function searchNewest(
  db: ZoteroDatabase,
  match: string,
  { libraryIDs, limit }: SearchScope,
): SearchRow[] {
  return db.all(
    newestItems({ libraryIDs: JSON.stringify(libraryIDs), match, limit }),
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
    rows: page.flatMap((row) =>
      row.itemID === null
        ? []
        : [{ itemID: row.itemID, libraryID: row.libraryID, key: row.key }],
    ),
    next:
      edge === undefined ? null : { modified: edge.modified, key: edge.key },
  };
}

export interface RecentRow extends SearchRow {
  readonly lastActivity: number | null;
}

export function searchRecent(
  db: ZoteroDatabase,
  { libraryIDs, limit }: SearchScope,
): RecentRow[] {
  return db.all(recentItems({ libraryIDs: JSON.stringify(libraryIDs), limit }));
}

export function searchRecentByKey(
  db: ZoteroDatabase,
  keys: readonly { readonly libraryID: number; readonly key: string }[],
): RecentRow[] {
  if (keys.length === 0) return [];
  return db.all(
    recentItemsByKey({
      keys: JSON.stringify(keys.map(({ libraryID, key }) => [libraryID, key])),
    }),
  );
}

export const searchLibraryGroups = (db: ZoteroDatabase) =>
  db.all(libraryGroups());

export type SearchToken = readonly [term: string, start: number, end: number];

export function searchTokens(db: ZoteroDatabase, text: string): SearchToken[] {
  const row = db.get<{ tokens: string }>(
    sql`select zot_tokens(${text}) as tokens`,
  );
  return JSON.parse(row?.tokens ?? "[]") as SearchToken[];
}

export function hasTermWithPrefix(
  db: ZoteroDatabase,
  prefix: string,
  libraryIDs: readonly number[],
): boolean {
  return (
    db.get(termWithPrefix({ libraryIDs: JSON.stringify(libraryIDs), prefix }))!
      .found === 1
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
        where exists (select 1 from itemIndex as s
          join itemIndexItems as d on d.itemID = s.rowid ${requested(libraryIDs)}
          where itemIndex match '"' || replace(c.term, '"', '""') || '"')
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

export interface SearchHighlightWords {
  readonly words: readonly string[];
  /** The fewest letters of a word that are marked inside a longer word. Null marks none there. */
  readonly inside: number | null;
}

export function searchHighlights(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
  { words, inside }: SearchHighlightWords,
): Map<number, SearchHighlights> {
  if (itemIDs.length === 0 || words.length === 0) return new Map();
  const query = words.join(" ");
  const ranges = (field: string) =>
    sql`zot_highlight(s.${sql.identifier(field)}, ${query}, ${inside})`;
  return new Map(
    db
      .all<
        { itemID: number; title: string } & Record<
          (typeof INDEXED_MATCH_FIELDS)[number],
          string | null
        > &
          Record<`${(typeof INDEXED_MATCH_FIELDS)[number]}Ranges`, string>
      >(
        sql`select j.value as itemID, ${ranges("title")} as title,
          s.shortTitle, ${ranges("shortTitle")} as shortTitleRanges,
          s.creators, ${ranges("creators")} as creatorsRanges,
          s.venue, ${ranges("venue")} as venueRanges,
          s.year, ${ranges("year")} as yearRanges
          from json_each(${JSON.stringify(itemIDs)}) as j join itemIndex as s on s.rowid = j.value`,
      )
      .map((row) => [
        row.itemID,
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
