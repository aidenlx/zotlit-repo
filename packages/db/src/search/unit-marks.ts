import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import type { SearchToken } from "./statements.ts";
import type { UnitKind, UnitQuery, UnitRange } from "./unit-search.ts";
import { unitTokens } from "./unit-search.ts";

export type MarkKind = UnitKind | "item";

export const MARK_FIELDS = [
  "title",
  "shortTitle",
  "creators",
  "venue",
  "year",
  "text",
  "comment",
  "abstract",
] as const;

export type MarkField = (typeof MARK_FIELDS)[number];

export interface MarkUnit {
  readonly kind: MarkKind;
  readonly itemID: number;
}

export interface MarkedField {
  readonly field: MarkField;
  /** The whole stored text. */
  readonly text: string;
  /** UTF-16 offsets in the text, in order, with no overlap. */
  readonly ranges: UnitRange[];
}

export interface UnitMarks {
  readonly pageLabel: string | null;
  /** Each field of the unit that has text, with or without ranges. */
  readonly fields: MarkedField[];
}

type MarkRow =
  | {
      readonly unit: number;
      readonly field: MarkField | "pageLabel";
      readonly text: string;
      readonly term: null;
      readonly ranges: null;
    }
  | {
      readonly unit: number;
      readonly field: MarkField;
      readonly text: null;
      readonly term: number;
      readonly ranges: string;
    };

const WHITESPACE = /[\s\x85]/gu;
const RUN_JOINER = "\x1f";

const abstractField = sql`(select fieldID from fieldsCombined where fieldName = 'abstractNote')`;

function readMarkRows(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  words: readonly string[],
): MarkRow[] {
  return db.all<MarkRow>(
    sql`with u as materialized (
        select j.key as unit, j.value ->> 0 as kind, j.value ->> 1 as itemID
        from json_each(${JSON.stringify(units.map(({ kind, itemID }) => [kind, itemID]))}) as j
      ), f as materialized (
        select u.unit, e.key as field, e.value as text
          from u cross join itemIndex as s on s.rowid = u.itemID
          cross join json_each(json_object('title', s.title, 'shortTitle', s.shortTitle,
            'creators', s.creators, 'venue', s.venue, 'year', s.year)) as e
          where u.kind = 'item' and e.value <> ''
        union all
        select u.unit, e.key, e.value
          from u cross join itemAnnotations as n on n.itemID = u.itemID
          cross join json_each(json_object('text', n.text, 'comment', n.comment, 'pageLabel', n.pageLabel)) as e
          where u.kind = 'annotation' and e.value <> ''
        union all
        select u.unit, 'abstract', v.value
          from u cross join itemData as d on d.itemID = u.itemID and d.fieldID = ${abstractField}
          cross join itemDataValues as v on v.valueID = d.valueID
          where u.kind = 'abstract' and v.value <> ''
      )
      select unit, field, text, null as term, null as ranges from f
      union all
      select unit, field, null, term, ranges from (
        select f.unit, f.field, t.key as term, zot_highlight(f.text, t.value) as ranges
        from f cross join json_each(${JSON.stringify(words)}) as t
        where f.field <> 'pageLabel')
      where ranges <> '[]'`,
  );
}

const joined = (tokens: readonly SearchToken[]): string =>
  tokens.map(([term]) => term).join("");

function utf16Offsets(text: string): Map<number, number> {
  const offsets = new Map([[0, 0]]);
  let bytes = 0;
  let units = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    units += character.length;
    offsets.set(bytes, units);
  }
  return offsets;
}

export interface MarkedRange {
  readonly range: UnitRange;
  /** The text in the range. */
  readonly text: string;
  /** The tokens of the text, with byte offsets in it. */
  readonly tokens: readonly SearchToken[];
}

/**
 * The part of a range that a term which is not a prefix accepts: the whole range when its tokens, joined, are the term's tokens, joined; else each run of tokens in the range that joins to the term.
 *
 * @param term - the tokens of the term, joined with no separator
 */
export function exactRanges(
  { range: [start, end], text, tokens }: MarkedRange,
  term: string,
): UnitRange[] {
  if (joined(tokens) === term) return [[start, end]];
  const offsets = utf16Offsets(text);
  const runs: UnitRange[] = [];
  for (const [first, [, from]] of tokens.entries()) {
    let run = "";
    for (const [token, , to] of tokens.slice(first)) {
      run += token;
      if (!term.startsWith(run)) break;
      if (run === term) {
        runs.push([start + offsets.get(from)!, start + offsets.get(to)!]);
        break;
      }
    }
  }
  return runs;
}

export function mergedRanges(ranges: readonly UnitRange[]): UnitRange[] {
  const merged: UnitRange[] = [];
  for (const [start, end] of ranges.toSorted(([a, b], [c, d]) =>
    a === c ? b - d : a - c,
  )) {
    const last = merged.at(-1);
    if (last !== undefined && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/**
 * The stored text of each field of each unit, and the ranges of the positive terms of the query in it. zot_highlight marks one term at a time. The last token of each word of a term is a prefix there, so a range of a term that is not the prefix term of the query stays only where its tokens are those of the term (see {@link exactRanges}). The prefix term keeps the ranges of zot_highlight.
 *
 * Runs two statements for any number of units: the texts with the ranges, and the tokens of the ranges to check.
 */
export function unitMarks(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  query: UnitQuery,
): UnitMarks[] {
  if (units.length === 0) return [];
  const terms = query.positive.map(({ tokens }) => joined(tokens));
  const prefixTerm = query.prefix ? terms.length - 1 : -1;
  const rows = readMarkRows(
    db,
    units,
    query.positive.map(({ text }) => text.replaceAll(WHITESPACE, RUN_JOINER)),
  );
  const place = (unit: number, field: MarkField) => `${unit} ${field}`;
  const texts = new Map<string, string>();
  const pageLabels = new Map<number, string>();
  const found: { at: string; term: number; range: UnitRange }[] = [];
  for (const row of rows) {
    if (row.term !== null)
      for (const range of JSON.parse(row.ranges) as UnitRange[])
        found.push({ at: place(row.unit, row.field), term: row.term, range });
    else if (row.field === "pageLabel") pageLabels.set(row.unit, row.text);
    else texts.set(place(row.unit, row.field), row.text);
  }
  const marked = ({ at, range: [start, end] }: (typeof found)[number]) =>
    texts.get(at)!.slice(start, end);
  const checked = found.filter(({ term }) => term !== prefixTerm);
  const tokens = unitTokens(db, checked.map(marked));
  const exact = new Map(
    checked.map((match, index) => [
      match,
      exactRanges(
        { range: match.range, text: marked(match), tokens: tokens[index]! },
        terms[match.term]!,
      ),
    ]),
  );
  const ranges = new Map<string, UnitRange[]>();
  for (const match of found)
    ranges.set(match.at, [
      ...(ranges.get(match.at) ?? []),
      ...(exact.get(match) ?? [match.range]),
    ]);
  return units.map((_, unit) => ({
    pageLabel: pageLabels.get(unit) ?? null,
    fields: MARK_FIELDS.flatMap((field): MarkedField[] => {
      const text = texts.get(place(unit, field));
      return text === undefined
        ? []
        : [
            {
              field,
              text,
              ranges: mergedRanges(ranges.get(place(unit, field)) ?? []),
            },
          ];
    }),
  }));
}
