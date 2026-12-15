import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import type { SearchToken } from "./statements.ts";
import type { UnitKind, UnitQuery, UnitRange } from "./unit-search.ts";
import { unitTokens } from "./unit-search.ts";

type MarkKind = UnitKind | "item";

const MARK_FIELDS = [
  "title",
  "shortTitle",
  "creators",
  "venue",
  "year",
  "text",
  "comment",
  "abstract",
] as const;

type MarkField = (typeof MARK_FIELDS)[number];

export interface MarkUnit {
  readonly kind: MarkKind;
  readonly itemID: number;
  /** The Zotero key of the unit. A unit whose itemID now has another key gives no field. */
  readonly key: string;
}

interface MarkedField {
  readonly field: MarkField;
  /** The whole stored text. */
  readonly text: string;
  /** UTF-16 offsets in the text, in order, with no overlap and no two that touch. */
  readonly ranges: UnitRange[];
}

export interface UnitMarks {
  readonly pageLabel: string | null;
  /** Each field of the unit that has text, with or without ranges. */
  readonly fields: MarkedField[];
}

interface FieldRow {
  readonly unit: number;
  readonly field: MarkField | "pageLabel";
  readonly text: string;
  /** The ranges of all terms together, as JSON; null for the page label. */
  readonly ranges: string | null;
}

const WHITESPACE = /[\s\x85]/gu;
const RUN_JOINER = "\x1f";

const abstractField = sql`(select fieldID from fieldsCombined where fieldName = 'abstractNote')`;

const unitTexts = (units: readonly MarkUnit[]) =>
  sql`with u as materialized (
      select j.key as unit, j.value ->> 0 as kind, i.itemID
      from json_each(${JSON.stringify(units.map(({ kind, itemID, key }) => [kind, itemID, key]))}) as j
      cross join items as i on i.itemID = j.value ->> 1 and i.key = j.value ->> 2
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
    )`;

/** The number of characters of the texts that the marks of each unit read, in the order of the units. */
export function unitTextLengths(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
): number[] {
  if (units.length === 0) return [];
  const lengths = new Map(
    db
      .all<{ unit: number; length: number }>(
        sql`${unitTexts(units)}
          select unit, sum(length(text)) as length from f where field <> 'pageLabel' group by unit`,
      )
      .map(({ unit, length }) => [Number(unit), Number(length)]),
  );
  return units.map((_, unit) => lengths.get(unit) ?? 0);
}

function readFields(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  words: string,
): FieldRow[] {
  return db.all<FieldRow>(
    sql`${unitTexts(units)}
      select unit, field, text, iif(field = 'pageLabel', null, zot_highlight(text, ${words})) as ranges from f`,
  );
}

function readTermRanges(
  db: ZoteroDatabase,
  pieces: readonly string[],
  words: readonly string[],
): {
  readonly piece: number;
  readonly term: number;
  readonly ranges: string;
}[] {
  return db.all(
    sql`select piece, term, ranges from (
        select p.key as piece, t.key as term, zot_highlight(p.value, t.value) as ranges
        from json_each(${JSON.stringify(pieces)}) as p cross join json_each(${JSON.stringify(words)}) as t)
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

interface MarkedRange {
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
    if (last !== undefined && start <= last[1])
      last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

const SPACE = /[\s\x85]/u;

/** A space inside one of the two tags with a space that the Search Tokenizer skips (`<span style=…>`, `<span class=…>`). */
const inTag = (text: string, at: number) => text.startsWith("<span", at - 5);

const separates = (text: string, at: number) =>
  SPACE.test(text[at]!) && !inTag(text, at);

/** A Han, kana or Hangul syllable letter, which joins no letter before it. */
const standsAlone = (code: number) =>
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0x3041 && code <= 0x3096) ||
  (code >= 0x30a1 && code <= 0x30fa) ||
  (code >= 0xac00 && code <= 0xd7a3);

/**
 * A place where the Search Tokenizer gives the same tokens on each side whether the text goes on or ends there: at a space, or before a letter of a script with no spaces.
 */
const cuts = (text: string, at: number) =>
  at === 0 ||
  at === text.length ||
  separates(text, at - 1) ||
  separates(text, at) ||
  standsAlone(text.charCodeAt(at));

/**
 * The pieces of a text that hold its ranges, each one from a cut to a cut (see {@link cuts}), in order and with no overlap. A term marks the same ranges in a piece as in the whole text, so a piece is all that the marks of one term read.
 */
export function pieces(
  text: string,
  ranges: readonly UnitRange[],
): UnitRange[] {
  const found: UnitRange[] = [];
  for (const [start, end] of ranges) {
    const last = found.at(-1);
    const floor = last?.[1] ?? 0;
    let from = start;
    while (from > floor && !cuts(text, from)) from--;
    let to = Math.max(end, floor);
    while (to < text.length && !cuts(text, to)) to++;
    if (last !== undefined && from <= last[1]) last[1] = to;
    else found.push([from, to]);
  }
  return found;
}

interface TermRange {
  readonly at: string;
  readonly term: number;
  readonly range: UnitRange;
}

/**
 * The stored text of each field of each unit, and the ranges of the positive terms of the query in it. One zot_highlight call marks all terms in each text. With more than one term, zot_highlight marks each term again in the pieces of the text around the ranges only (see {@link pieces}), so that each range has its term. The last token of each word of a term is a prefix there, so a range of a term that is not the prefix term of the query stays only where its tokens are those of the term (see {@link exactRanges}). The prefix term keeps the ranges of zot_highlight.
 *
 * Runs three statements at most for any number of units: the texts with the ranges of all terms, the ranges of each term in the pieces, and the tokens of the ranges to check.
 */
export function unitMarks(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  query: UnitQuery,
): UnitMarks[] {
  if (units.length === 0) return [];
  const terms = query.positive.map(({ tokens }) => joined(tokens));
  const prefixTerm = query.prefix ? terms.length - 1 : -1;
  const words = query.positive.map(({ text }) =>
    text.replaceAll(WHITESPACE, RUN_JOINER),
  );
  const rows = readFields(db, units, words.join(" "));
  const place = (unit: number, field: MarkField) => `${unit} ${field}`;
  const texts = new Map<string, string>();
  const pageLabels = new Map<number, string>();
  const marked: { readonly at: string; readonly ranges: UnitRange[] }[] = [];
  for (const row of rows) {
    if (row.field === "pageLabel") {
      pageLabels.set(row.unit, row.text);
      continue;
    }
    const at = place(row.unit, row.field);
    texts.set(at, row.text);
    const ranges = JSON.parse(row.ranges!) as UnitRange[];
    if (ranges.length > 0) marked.push({ at, ranges });
  }
  const found: TermRange[] =
    words.length === 1
      ? marked.flatMap(({ at, ranges }) =>
          ranges.map((range) => ({ at, term: 0, range })),
        )
      : termRanges(
          db,
          words,
          marked.flatMap(({ at, ranges }) => {
            const text = texts.get(at)!;
            return pieces(text, ranges).map(([start, end]) => ({
              at,
              start,
              text: text.slice(start, end),
            }));
          }),
        );
  const markedText = ({ at, range: [start, end] }: TermRange) =>
    texts.get(at)!.slice(start, end);
  const checked = found.filter(({ term }) => term !== prefixTerm);
  const tokens = unitTokens(db, checked.map(markedText));
  const exact = new Map(
    checked.map((match, index) => [
      match,
      exactRanges(
        { range: match.range, text: markedText(match), tokens: tokens[index]! },
        terms[match.term]!,
      ),
    ]),
  );
  const foundAt = Map.groupBy(found, ({ at }) => at);
  return units.map((_, unit) => ({
    pageLabel: pageLabels.get(unit) ?? null,
    fields: MARK_FIELDS.flatMap((field): MarkedField[] => {
      const at = place(unit, field);
      const text = texts.get(at);
      if (text === undefined) return [];
      const ranges = (foundAt.get(at) ?? []).flatMap(
        (match) => exact.get(match) ?? [match.range],
      );
      return [{ field, text, ranges: mergedRanges(ranges) }];
    }),
  }));
}

interface Piece {
  readonly at: string;
  /** The offset of the piece in its text. */
  readonly start: number;
  readonly text: string;
}

function termRanges(
  db: ZoteroDatabase,
  words: readonly string[],
  found: readonly Piece[],
): TermRange[] {
  return readTermRanges(
    db,
    found.map(({ text }) => text),
    words,
  ).flatMap(({ piece, term, ranges }) => {
    const { at, start: shift } = found[piece]!;
    return (JSON.parse(ranges) as UnitRange[]).map(
      ([start, end]): TermRange => ({
        at,
        term,
        range: [start + shift, end + shift],
      }),
    );
  });
}
