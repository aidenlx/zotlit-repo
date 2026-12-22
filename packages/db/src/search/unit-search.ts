import type { ZoteroDatabase } from "#client/database.ts";

import type { SearchGroup } from "@zotlit/shared/search-string";
import { sql } from "@zotlit/sqlite";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";
import { childTypes } from "./records.ts";
import {
  countMetaTables,
  unitBuildCounts,
  unitIndexState,
  unitRanksBetween,
  unitRanksIn,
  unitsInWindow,
  unitsUnderPapers,
} from "./sql/queries.gen.ts";
import type { SearchToken } from "./statements.ts";
import {
  UNIT_PHRASE_TOKENS,
  UNIT_PREFIX_CHARACTERS,
  UNIT_PREFIX_OR_TERMS,
  UNIT_TERMS,
} from "./unit-limits.ts";
import { UNIT_INDEX_VERSION } from "./units.ts";

export type UnitKind = "annotation" | "abstract" | "note";

export type UnitColumn = "text" | "comment" | "abstract" | "note";

export interface UnitTerm {
  readonly text: string;
  readonly quoted: boolean;
  readonly excluded: boolean;
}

export const UNIT_RANKED_PER_HIT = 4;

const UNIT_COLUMNS = [
  "text",
  "comment",
  "abstract",
  "note",
] as const satisfies readonly UnitColumn[];

const KIND_OF_COLUMN: Readonly<Record<UnitColumn, UnitKind>> = {
  text: "annotation",
  comment: "annotation",
  abstract: "abstract",
  note: "note",
};

interface UnitPhrase {
  readonly text: string;
  readonly tokens: readonly SearchToken[];
}

export interface UnitQuery {
  readonly positive: readonly (readonly UnitPhrase[])[];
  readonly excluded: readonly UnitPhrase[];
  readonly prefix: boolean;
  readonly columns: string | null;
  readonly cut: boolean;
  readonly longPhrase: boolean;
  readonly droppedTerms: boolean;
}

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();

const bytesBefore = (text: string, end: number): string =>
  FROM_UTF8.decode(UTF8.encode(text).subarray(0, end));

export const unitTermText = (term: UnitTerm): string =>
  term.text.replaceAll("\0", "").toWellFormed();

const bounded = (text: string, tokens: readonly SearchToken[]): UnitPhrase =>
  tokens.length <= UNIT_PHRASE_TOKENS
    ? { text, tokens }
    : {
        text: bytesBefore(text, tokens[UNIT_PHRASE_TOKENS - 1]![2]),
        tokens: tokens.slice(0, UNIT_PHRASE_TOKENS),
      };

export function unitQuery(
  groups: readonly SearchGroup<UnitTerm>[],
  tokens: readonly (readonly SearchToken[])[],
  kinds?: readonly UnitKind[],
): UnitQuery | null {
  if (kinds?.length === 0) return null;
  const terms = groups.flatMap((group, place) =>
    group.map((term) => ({ term, group: place })),
  );
  const found = terms.flatMap(({ term, group }, index) => {
    const own = tokens[index]!;
    return own.length === 0
      ? []
      : [{ term, group, index, phrase: bounded(unitTermText(term), own) }];
  });
  const kept = found.slice(0, UNIT_TERMS);
  const positive = kept.filter(({ term }) => !term.excluded);
  if (positive.length === 0) return null;
  const last = positive.at(-1)!;
  const grouped = Map.groupBy(positive, ({ group }) => group)
    .values()
    .map((phrases) => phrases.map(({ phrase }) => phrase))
    .toArray();
  const orTerms = grouped.flatMap((group) => (group.length > 1 ? group : []));
  const only = new Set(kinds);
  const columns = UNIT_COLUMNS.filter((column) =>
    only.has(KIND_OF_COLUMN[column]),
  );
  const longPhrase = kept.some(
    ({ index, phrase }) => phrase.tokens.length < tokens[index]!.length,
  );
  const droppedTerms = found.length > UNIT_TERMS;
  return {
    positive: grouped,
    excluded: kept
      .filter(({ term }) => term.excluded)
      .map(({ phrase }) => phrase),
    prefix:
      orTerms.length <= UNIT_PREFIX_OR_TERMS &&
      last.index === terms.findLastIndex(({ term }) => !term.excluded) &&
      !last.term.quoted &&
      Array.from(last.phrase.tokens.at(-1)![0]).length >=
        UNIT_PREFIX_CHARACTERS,
    columns:
      kinds === undefined || columns.length === UNIT_COLUMNS.length
        ? null
        : `{${columns.join(" ")}}`,
    cut: droppedTerms || longPhrase,
    longPhrase,
    droppedTerms,
  };
}

const phrase = (text: string): string => `"${text.replaceAll('"', '""')}"`;

export function unitMatch(query: UnitQuery): string {
  const clauses = query.positive.map((group, place) => {
    const prefixed = query.prefix && place === query.positive.length - 1;
    const phrases = group.map(({ text }, index) =>
      prefixed && index === group.length - 1
        ? `${phrase(text)} OR ${phrase(text)} *`
        : phrase(text),
    );
    return group.length === 1 && !prefixed
      ? phrases[0]!
      : `(${phrases.join(" OR ")})`;
  });
  const body = clauses.join(" AND ");
  const expression =
    query.excluded.length === 0
      ? body
      : `(${body}) NOT (${query.excluded.map(({ text }) => phrase(text)).join(" OR ")})`;
  return query.columns === null
    ? expression
    : `${query.columns} : (${expression})`;
}

export function unitTokens(
  db: ZoteroDatabase,
  texts: readonly string[],
): SearchToken[][] {
  if (texts.length === 0) return [];
  return db
    .all<{ tokens: string }>(
      sql`select zot_tokens(j.value) as tokens from json_each(${JSON.stringify(texts)}) as j order by j.key`,
    )
    .map((row) => JSON.parse(row.tokens) as SearchToken[]);
}

export interface UnitRow {
  readonly kind: UnitKind;
  readonly key: string;
  readonly itemID: number;
  readonly attachmentID: number | null;
  readonly parentItemID: number;
  readonly libraryID: number;
  readonly score: number;
}

export interface UnitWindow {
  readonly seen: number;
  readonly ranked: number;
  readonly more: boolean;
  readonly rows: UnitRow[];
}

export interface UnitWindowRequest {
  readonly match: string;
  readonly libraryIDs: readonly number[];
  readonly limit: number;
  readonly window: number;
  readonly take: number;
}

export function unitWindow(
  db: ZoteroDatabase,
  { match, libraryIDs, limit, window, take }: UnitWindowRequest,
): UnitWindow {
  const [counts, ...rows] = db.all(
    unitsInWindow({
      match,
      libraryIDs: JSON.stringify(libraryIDs),
      limit,
      window,
      take,
    }),
  );
  return {
    seen: counts!.seen!,
    ranked: counts!.ranked!,
    more: counts!.more === 1,
    rows: rows.map(
      ({ seen: _seen, ranked: _ranked, more: _more, ...row }) => row as UnitRow,
    ),
  };
}

export interface UnitRank {
  readonly unitID: number;
  readonly rank: number;
}

export interface UnitWindowRanks {
  readonly more: boolean;
  readonly ranks: readonly UnitRank[];
}

export function unitWindowRanks(
  db: ZoteroDatabase,
  {
    match,
    window,
    below = Number.MAX_SAFE_INTEGER,
    above = 0,
  }: Pick<UnitWindowRequest, "match" | "window"> & {
    readonly below?: number | undefined;
    readonly above?: number | undefined;
  },
): UnitWindowRanks {
  const rows = db.all(
    unitRanksBetween({ match, below, above, limit: window + 1 }),
  ) as UnitRank[];
  return { more: rows.length > window, ranks: rows.slice(0, window) };
}

export function unitsOfPapers(
  db: ZoteroDatabase,
  paperIDs: readonly number[],
): number[] {
  return db
    .all(unitsUnderPapers({ paperIDs: JSON.stringify(paperIDs) }))
    .map(({ unitID }) => unitID);
}

export function unitSetRanks(
  db: ZoteroDatabase,
  {
    match,
    unitIDs,
  }: { readonly match: string; readonly unitIDs: readonly number[] },
): UnitRank[] {
  if (unitIDs.length === 0) return [];
  return db.all(
    unitRanksIn({
      match,
      first: Math.min(...unitIDs),
      last: Math.max(...unitIDs),
      unitIDs: JSON.stringify(unitIDs),
    }),
  ) as UnitRank[];
}

export function unitWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
    hit,
  }: {
    readonly ranks: readonly UnitRank[];
    readonly hit: HitCondition | null;
  } & Pick<UnitWindowRequest, "libraryIDs">,
): UnitRow[] {
  const rankOf = new Map(ranks.map(({ unitID, rank }) => [unitID, rank]));
  return db
    .all<Omit<UnitRow, "score"> & { unitID: number }>(
      sql`with s as materialized (
          select u.unitID, u.kind, u.key, u.itemID, u.libraryID, r.key as place
          from json_each(${JSON.stringify(ranks.map(({ unitID }) => unitID))}) as r
          cross join unitIndexUnits as u on u.unitID = r.value
          cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
        )
        select s.unitID, s.kind, s.key, s.itemID, a.itemID as attachmentID, p.itemID as parentItemID, s.libraryID
        from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID
        left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID
        left join itemAttachments as a on a.itemID = n.parentItemID
        left join itemNotes as o on s.kind = 'note' and o.itemID = i.itemID
        cross join items as p on p.itemID = case s.kind when 'annotation' then a.parentItemID when 'note' then o.parentItemID else i.itemID end
        cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
        where t.typeName not in (${childTypes})
          and i.itemID not in (select itemID from deletedItems)
          and p.itemID not in (select itemID from deletedItems)
          and (s.kind <> 'annotation' or a.itemID not in (select itemID from deletedItems))
          and ${hitHolds(hit, { unit: sql`s.itemID`, attachment: sql`a.itemID`, paper: sql`p.itemID`, color: sql`n.color` })}
        order by s.place`,
    )
    .map(({ unitID, ...row }) => ({ ...row, score: -rankOf.get(unitID)! }));
}

export type UnitRange = [start: number, end: number];

export type UnitIndexMeta =
  | { readonly _tag: "outdated" }
  | { readonly _tag: "building"; readonly cursor: number }
  | { readonly _tag: "ready" };

export function readUnitIndexMeta(db: ZoteroDatabase): UnitIndexMeta {
  if (db.get(countMetaTables())!.count < 2) return { _tag: "outdated" };
  const { version, tokenizer, itemTokenizer, cursor } =
    db.get(unitIndexState())!;
  if (
    version !== UNIT_INDEX_VERSION ||
    tokenizer === null ||
    tokenizer !== itemTokenizer
  )
    return { _tag: "outdated" };
  return cursor === null ? { _tag: "ready" } : { _tag: "building", cursor };
}

export function unitBuildProgress(
  db: ZoteroDatabase,
  cursor: number,
): { readonly done: number; readonly total: number } {
  return db.get(unitBuildCounts({ cursor }))!;
}
