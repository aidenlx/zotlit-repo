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
export const UNIT_PREFIX_TERMS = 16;
export const UNIT_WINDOW = 2000;
export const UNIT_RANKED_PER_HIT = 4;

// The comment is the researcher's own words, the text the passage that the
// researcher marked, the abstract the authors' words about the whole paper.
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
  readonly prefix: { readonly lead: string; readonly token: string } | null;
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
    const own = tokens[index] ?? [];
    return own.length === 0
      ? []
      : [{ term, index, phrase: bounded(unitTermText(term), own) }];
  });
  const kept = found.slice(0, UNIT_TERMS);
  const positive = kept.filter(({ term }) => !term.excluded);
  if (positive.length === 0) return null;
  const last = kept.at(-1)!;
  const lastToken = last.phrase.tokens.at(-1)!;
  const only = new Set(kinds);
  return {
    positive: positive.map(({ phrase }) => phrase),
    excluded: kept
      .filter(({ term }) => term.excluded)
      .map(({ phrase }) => phrase),
    prefix:
      last.index === terms.length - 1 &&
      !last.term.quoted &&
      !last.term.excluded
        ? {
            lead: bytesBefore(last.phrase.text, lastToken[1]),
            token: lastToken[0],
          }
        : null,
    columns: only.size === 1 ? KIND_COLUMNS[[...only][0]!] : null,
    cut:
      found.length > UNIT_TERMS ||
      kept.some(
        ({ index, phrase }) => phrase.tokens.length < tokens[index]!.length,
      ),
  };
}

const phrase = (text: string): string => `"${text.replaceAll('"', '""')}"`;

export function unitMatch(
  query: UnitQuery,
  prefixTerms: readonly string[],
): { readonly match: string; readonly cut: boolean } {
  const { prefix } = query;
  const alternatives = prefixTerms.slice(0, UNIT_PREFIX_TERMS);
  const longer =
    prefix !== null && alternatives.some((term) => term !== prefix.token);
  const clauses = query.positive.map(({ text }, index) =>
    longer && index === query.positive.length - 1
      ? `(${[text, ...alternatives.map((term) => prefix.lead + term)].map(phrase).join(" OR ")})`
      : phrase(text),
  );
  const body = clauses.join(" AND ");
  const expression =
    query.excluded.length === 0
      ? body
      : `(${body}) NOT (${query.excluded.map(({ text }) => phrase(text)).join(" OR ")})`;
  return {
    match:
      query.columns === null
        ? expression
        : `${query.columns} : (${expression})`,
    cut: query.cut || prefixTerms.length > UNIT_PREFIX_TERMS,
  };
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

const TOP = String.fromCodePoint(0x10ffff);

export function unitPrefixTerms(
  db: ZoteroDatabase,
  token: string,
  limit: number,
): string[] {
  const end = token + TOP;
  return db
    .all<{ term: string }>(
      sql`with recursive t(term, n) as (
          select (select term from unitIndexTerms where term >= ${token} and term < ${end} order by term limit 1), 1
          union all
          select (select v.term from unitIndexTerms as v where v.term >= (t.term || char(1)) and v.term < ${end} order by v.term limit 1), t.n + 1
            from t where t.term is not null and t.n < ${limit})
        select term from t where term is not null`,
    )
    .map((row) => row.term);
}

export interface UnitRow {
  readonly kind: UnitKind;
  readonly key: string;
  readonly itemID: number;
  readonly parentItemID: number;
  readonly libraryID: number;
  readonly score: number;
}

export interface UnitWindow {
  readonly seen: number;
  readonly ranked: number;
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
  | (UnitRow & { readonly seen: null; readonly ranked: null })
  | (Record<keyof UnitRow, null> & {
      readonly seen: number;
      readonly ranked: number;
    });

export function unitWindow(
  db: ZoteroDatabase,
  { match, libraryIDs, limit, window, take }: UnitWindowRequest,
): UnitWindow {
  const rows = db.all<WindowRow>(
    sql`with w as materialized (
        select rowid as unitID, ${BM25} as rank from unitIndex
        where unitIndex match ${match} order by rowid desc limit ${window}
      ), r as materialized (
        select unitID, rank from w
        where rank <= ifnull((select rank from w order by rank limit 1 offset ${take - 1}), rank)
      ), s as materialized (
        select u.kind, u.key, u.itemID, u.libraryID, r.rank
        from r cross join unitIndexUnits as u on u.unitID = r.unitID
        cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
        order by r.rank, u.key, l.key limit ${window}
      )
      select null as kind, null as key, null as itemID, null as parentItemID, null as libraryID,
        null as score, (select count(*) from w) as seen, (select count(*) from r) as ranked
      union all
      select *, null, null from (
        select s.kind, s.key, s.itemID, p.itemID, s.libraryID, -s.rank
        from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID
        left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID
        left join itemAttachments as a on a.itemID = n.parentItemID
        cross join items as p on p.itemID = iif(s.kind = 'annotation', a.parentItemID, i.itemID)
        cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
        where t.typeName not in (${childTypes})
          and i.itemID not in (select itemID from deletedItems)
          and p.itemID not in (select itemID from deletedItems)
          and (s.kind = 'abstract' or (exists (select 1 from items where itemID = a.itemID)
            and a.itemID not in (select itemID from deletedItems)))
        limit ${limit})`,
  );
  const counts = rows.find((row) => row.kind === null);
  return {
    seen: Number(counts?.seen ?? 0),
    ranked: Number(counts?.ranked ?? 0),
    rows: rows.flatMap((row): UnitRow[] =>
      row.kind === null
        ? []
        : [
            {
              kind: row.kind,
              key: row.key,
              itemID: Number(row.itemID),
              parentItemID: Number(row.parentItemID),
              libraryID: Number(row.libraryID),
              score: row.score,
            },
          ],
    ),
  };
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

const numberOrNull = (value: number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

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
  );
  const tokenizer = numberOrNull(row?.tokenizer);
  if (
    numberOrNull(row?.version) !== UNIT_INDEX_VERSION ||
    tokenizer === null ||
    tokenizer !== numberOrNull(row?.items)
  )
    return { _tag: "outdated" };
  const cursor = numberOrNull(row?.cursor);
  return cursor === null ? { _tag: "ready" } : { _tag: "building", cursor };
}

export function unitBuildProgress(
  db: ZoteroDatabase,
  cursor: number,
): { readonly done: number; readonly total: number } {
  const row = db.get<{ done: number; total: number }>(
    sql`select (select count(*) from items where itemID <= ${cursor}) as done,
      (select count(*) from items) as total`,
  );
  return { done: Number(row?.done ?? 0), total: Number(row?.total ?? 0) };
}
