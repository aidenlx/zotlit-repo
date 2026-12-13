import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { childTypes } from "./records.ts";
import type { SearchToken } from "./statements.ts";
import { UNIT_INDEX_VERSION } from "./units.ts";

export type UnitKind = "annotation" | "abstract";

export type UnitColumn = "text" | "comment" | "abstract";

export interface UnitTerm {
  readonly text: string;
  readonly quoted: boolean;
  readonly excluded: boolean;
}

export const UNIT_TERMS = 16;
export const UNIT_PHRASE_TOKENS = 16;
export const UNIT_PREFIX_CHARACTERS = 5;
export const UNIT_WINDOW = 2000;
export const UNIT_RANKED_PER_HIT = 4;

export const UNIT_WEIGHTS: Readonly<Record<UnitColumn, number>> = {
  text: 2,
  comment: 3,
  abstract: 1,
};

const UNIT_COLUMNS = [
  "text",
  "comment",
  "abstract",
] as const satisfies readonly UnitColumn[];

const KIND_COLUMNS: Readonly<Record<UnitKind, string>> = {
  annotation: "{text comment}",
  abstract: "{abstract}",
};

interface UnitPhrase {
  readonly text: string;
  readonly tokens: readonly SearchToken[];
}

export interface UnitQuery {
  readonly positive: readonly UnitPhrase[];
  readonly excluded: readonly UnitPhrase[];
  readonly prefix: boolean;
  readonly columns: string | null;
  readonly cut: boolean;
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
  terms: readonly UnitTerm[],
  tokens: readonly (readonly SearchToken[])[],
  kinds?: readonly UnitKind[],
): UnitQuery | null {
  if (kinds?.length === 0) return null;
  const found = terms.flatMap((term, index) => {
    const own = tokens[index]!;
    return own.length === 0
      ? []
      : [{ term, index, phrase: bounded(unitTermText(term), own) }];
  });
  const kept = found.slice(0, UNIT_TERMS);
  const positive = kept.filter(({ term }) => !term.excluded);
  if (positive.length === 0) return null;
  const last = kept.at(-1)!;
  const only = new Set(kinds);
  return {
    positive: positive.map(({ phrase }) => phrase),
    excluded: kept
      .filter(({ term }) => term.excluded)
      .map(({ phrase }) => phrase),
    prefix:
      last.index === terms.length - 1 &&
      !last.term.quoted &&
      !last.term.excluded &&
      Array.from(last.phrase.tokens.at(-1)![0]).length >=
        UNIT_PREFIX_CHARACTERS,
    columns: only.size === 1 ? KIND_COLUMNS[[...only][0]!] : null,
    cut:
      found.length > UNIT_TERMS ||
      kept.some(
        ({ index, phrase }) => phrase.tokens.length < tokens[index]!.length,
      ),
  };
}

const phrase = (text: string): string => `"${text.replaceAll('"', '""')}"`;

export function unitMatch(query: UnitQuery): string {
  const clauses = query.positive.map(({ text }, index) =>
    query.prefix && index === query.positive.length - 1
      ? `(${phrase(text)} OR ${phrase(text)} *)`
      : phrase(text),
  );
  const body = clauses.join(" AND ");
  const expression =
    query.excluded.length === 0
      ? body
      : `(${body}) NOT (${query.excluded.map(({ text }) => phrase(text)).join(" OR ")})`;
  return query.columns === null
    ? expression
    : `${query.columns} : (${expression})`;
}

const WHITESPACE = /[\s\x85]/gu;
const RUN_JOINER = "\x1f";

export const unitWords = (query: UnitQuery): string =>
  query.positive
    .map(({ text }) => text.replaceAll(WHITESPACE, RUN_JOINER))
    .join(" ");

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

const BM25 = sql.raw(
  `bm25(unitIndex, ${UNIT_COLUMNS.map((column) => UNIT_WEIGHTS[column]).join(", ")})`,
);

type WindowRow =
  | (UnitRow & {
      readonly seen: null;
      readonly ranked: null;
      readonly more: null;
    })
  | (Record<keyof UnitRow, null> & {
      readonly seen: number;
      readonly ranked: number;
      readonly more: number;
    });

const VISIBLE_UNITS = sql`from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID
        left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID
        left join itemAttachments as a on a.itemID = n.parentItemID
        cross join items as p on p.itemID = iif(s.kind = 'annotation', a.parentItemID, i.itemID)
        cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
        where t.typeName not in (${childTypes})
          and i.itemID not in (select itemID from deletedItems)
          and p.itemID not in (select itemID from deletedItems)
          and (s.kind = 'abstract' or a.itemID not in (select itemID from deletedItems))`;

export function unitWindow(
  db: ZoteroDatabase,
  { match, libraryIDs, limit, window, take }: UnitWindowRequest,
): UnitWindow {
  const rows = db.all<WindowRow>(
    sql`with f as materialized (
        select rowid as unitID, ${BM25} as rank from unitIndex
        where unitIndex match ${match} order by rowid desc limit ${window + 1}
      ), w as materialized (
        select unitID, rank from f order by unitID desc limit ${window}
      ), r as materialized (
        select unitID, rank from w
        where rank <= ifnull((select rank from w order by rank limit 1 offset ${take - 1}), rank)
      ), s as materialized (
        select u.kind, u.key, u.itemID, u.libraryID, r.rank
        from r cross join unitIndexUnits as u on u.unitID = r.unitID
        cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
        order by r.rank, u.key, l.key limit ${window}
      )
      select null as kind, null as key, null as itemID, null as attachmentID, null as parentItemID, null as libraryID,
        null as score, (select count(*) from w) as seen, (select count(*) from r) as ranked,
        (select count(*) from f) > ${window} as more
      union all
      select *, null, null, null from (
        select s.kind, s.key, s.itemID, a.itemID, p.itemID, s.libraryID, -s.rank
        ${VISIBLE_UNITS}
        limit ${limit})`,
  );
  const counts = rows.find((row) => row.kind === null)!;
  return {
    seen: Number(counts.seen),
    ranked: Number(counts.ranked),
    more: Number(counts.more) === 1,
    rows: rows.flatMap((row): UnitRow[] =>
      row.kind === null
        ? []
        : [
            {
              kind: row.kind,
              key: row.key,
              itemID: Number(row.itemID),
              attachmentID:
                row.attachmentID === null ? null : Number(row.attachmentID),
              parentItemID: Number(row.parentItemID),
              libraryID: Number(row.libraryID),
              score: row.score,
            },
          ],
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
  { match, window }: Pick<UnitWindowRequest, "match" | "window">,
): UnitWindowRanks {
  const rows = db.all<{ unitID: number; rank: number }>(
    sql`select rowid as unitID, ${BM25} as rank from unitIndex
      where unitIndex match ${match} order by rowid desc limit ${window + 1}`,
  );
  return {
    more: rows.length > window,
    ranks: rows.slice(0, window).map(({ unitID, rank }) => ({
      unitID: Number(unitID),
      rank,
    })),
  };
}

export function unitWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
  }: { readonly ranks: readonly UnitRank[] } & Pick<
    UnitWindowRequest,
    "libraryIDs"
  >,
): UnitRow[] {
  if (ranks.length === 0) return [];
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
        ${VISIBLE_UNITS}
        order by s.place`,
    )
    .map((row) => ({
      kind: row.kind,
      key: row.key,
      itemID: Number(row.itemID),
      attachmentID: row.attachmentID === null ? null : Number(row.attachmentID),
      parentItemID: Number(row.parentItemID),
      libraryID: Number(row.libraryID),
      score: -rankOf.get(Number(row.unitID))!,
    }));
}

export type UnitRange = [start: number, end: number];

export type UnitRanges = { [column in UnitColumn]?: UnitRange[] };

export function unitRanges(
  db: ZoteroDatabase,
  units: readonly Pick<UnitRow, "kind" | "itemID">[],
  words: string,
): UnitRanges[] {
  if (units.length === 0) return [];
  return db
    .all<Record<UnitColumn, string>>(
      sql`select zot_highlight(n.text, ${words}) as text, zot_highlight(n.comment, ${words}) as comment,
          zot_highlight(v.value, ${words}) as abstract
        from json_each(${JSON.stringify(units.map(({ kind, itemID }) => [kind, itemID]))}) as j
        left join itemAnnotations as n on j.value ->> 0 = 'annotation' and n.itemID = j.value ->> 1
        left join itemData as d on j.value ->> 0 = 'abstract' and d.itemID = j.value ->> 1
          and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'abstractNote')
        left join itemDataValues as v on v.valueID = d.valueID
        order by j.key`,
    )
    .map((row) =>
      Object.fromEntries(
        UNIT_COLUMNS.flatMap((column) => {
          const ranges = JSON.parse(row[column]) as UnitRange[];
          return ranges.length === 0 ? [] : [[column, ranges]];
        }),
      ),
    );
}

export type UnitIndexMeta =
  | { readonly _tag: "outdated" }
  | { readonly _tag: "building"; readonly cursor: number }
  | { readonly _tag: "ready" };

const numberOrNull = (value: number | null): number | null =>
  value === null ? null : Number(value);

export function readUnitIndexMeta(db: ZoteroDatabase): UnitIndexMeta {
  const tables = db.all(
    sql`select name from sqlite_master where type = 'table' and name in ('unitIndexMeta', 'itemIndexMeta')`,
  );
  if (tables.length < 2) return { _tag: "outdated" };
  const row = db.get<
    Record<"version" | "tokenizer" | "items" | "cursor", number | null>
  >(
    sql`select (select value from unitIndexMeta where key = 'version') as version,
      (select value from unitIndexMeta where key = 'tokenizer') as tokenizer,
      (select value from itemIndexMeta where key = 'tokenizer') as items,
      (select value from unitIndexMeta where key = 'cursor') as cursor`,
  )!;
  const tokenizer = numberOrNull(row.tokenizer);
  if (
    numberOrNull(row.version) !== UNIT_INDEX_VERSION ||
    tokenizer === null ||
    tokenizer !== numberOrNull(row.items)
  )
    return { _tag: "outdated" };
  const cursor = numberOrNull(row.cursor);
  return cursor === null ? { _tag: "ready" } : { _tag: "building", cursor };
}

export function unitBuildProgress(
  db: ZoteroDatabase,
  cursor: number,
): { readonly done: number; readonly total: number } {
  const row = db.get<{ done: number; total: number }>(
    sql`select (select count(*) from items where itemID <= ${cursor}) as done,
      (select count(*) from items) as total`,
  )!;
  return { done: Number(row.done), total: Number(row.total) };
}
