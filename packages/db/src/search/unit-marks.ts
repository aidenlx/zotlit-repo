import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { SearchToken } from "./statements.ts";
import type { UnitKind, UnitQuery, UnitRange } from "./unit-search.ts";
import { unitTokens } from "./unit-search.ts";

/** A page has its text in the PDF Text store, so it gets no field here. */
type MarkKind = UnitKind | "item" | "page";

const MARK_FIELDS = [
  "title",
  "shortTitle",
  "creators",
  "venue",
  "year",
  "text",
  "comment",
  "abstract",
  "note",
] as const;

type MarkField = (typeof MARK_FIELDS)[number];

export interface MarkUnit {
  readonly kind: MarkKind;
  readonly itemID: number;
  readonly key: string;
  readonly libraryID: number;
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

type FieldRow =
  | {
      readonly unit: number;
      readonly field: "pageLabel";
      readonly text: string;
      readonly ranges: null;
    }
  | {
      readonly unit: number;
      readonly field: MarkField;
      readonly text: string;
      readonly ranges: string;
    };

const WHITESPACE = /[\s\x85]/gu;
const RUN_JOINER = "\x1f";

const abstractField = sql`(select fieldID from fieldsCombined where fieldName = 'abstractNote')`;

const unitTexts = (units: readonly MarkUnit[]) =>
  sql`with u as materialized (
      select j.key as unit, j.value ->> 0 as kind, i.itemID
      from json_each(${JSON.stringify(units.map(({ kind, itemID, key, libraryID }) => [kind, itemID, key, libraryID]))}) as j
      cross join items as i on i.itemID = j.value ->> 1 and i.key = j.value ->> 2 and i.libraryID = j.value ->> 3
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
      union all
      select u.unit, 'note', zot_note_text(o.note)
        from u cross join itemNotes as o on o.itemID = u.itemID
        where u.kind = 'note' and zot_note_text(o.note) <> ''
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
      .map(({ unit, length }) => [unit, length]),
  );
  return units.map((_, unit) => lengths.get(unit) ?? 0);
}

function readFields(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  forms: readonly MarkForm[],
): FieldRow[] {
  return db.all<FieldRow>(
    sql`${unitTexts(units)}
      select unit, field, text, iif(field = 'pageLabel', null, ${anyRanges(sql`text`, forms)}) as ranges from f`,
  );
}

function readTermRanges(
  db: ZoteroDatabase,
  spans: readonly string[],
  forms: readonly MarkForm[],
): {
  readonly span: number;
  readonly term: number;
  readonly ranges: string;
}[] {
  return db.all(
    sql`select span, term, ranges from (
        select s.key as span, t.key as term, zot_highlight(s.value, t.value ->> 0, t.value ->> 1) as ranges
        from json_each(${JSON.stringify(spans)}) as s cross join json_each(${JSON.stringify(forms.map(({ word, inside }) => [word, inside]))}) as t)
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

const TAGS_WITH_A_SPACE = [
  '<span style="font-variant:small-caps;">',
  '<span class="nocase">',
] as const;

const inTagWithASpace = (text: string, at: number) =>
  TAGS_WITH_A_SPACE.some((tag) => {
    const space = tag.indexOf(" ");
    return at >= space && text.startsWith(tag, at - space);
  });

const isSpaceOutsideTags = (text: string, at: number) =>
  SPACE.test(text[at]!) && !inTagWithASpace(text, at);

const isHanKanaOrHangulSyllable = (code: number) =>
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0x3041 && code <= 0x3096) ||
  (code >= 0x30a1 && code <= 0x30fa) ||
  (code >= 0xac00 && code <= 0xd7a3);

const isTokenBoundary = (text: string, at: number) =>
  isSpaceOutsideTags(text, at - 1) ||
  isSpaceOutsideTags(text, at) ||
  isHanKanaOrHangulSyllable(text.charCodeAt(at));

export function tokenSpans(
  text: string,
  ranges: readonly UnitRange[],
): UnitRange[] {
  const found: UnitRange[] = [];
  for (const [start, end] of ranges) {
    const last = found.at(-1);
    const floor = last?.[1] ?? 0;
    let from = start;
    while (from > floor && !isTokenBoundary(text, from)) from--;
    let to = Math.max(end, floor);
    while (to < text.length && !isTokenBoundary(text, to)) to++;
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

export function unitMarks(
  db: ZoteroDatabase,
  units: readonly MarkUnit[],
  query: UnitQuery,
): UnitMarks[] {
  if (units.length === 0) return [];
  const rows = readFields(db, units, markForms(query));
  const place = (unit: number, field: MarkField) => `${unit} ${field}`;
  const texts = new Map<string, string>();
  const pageLabels = new Map<number, string>();
  const marked: MarkedText[] = [];
  for (const row of rows) {
    if (row.field === "pageLabel") {
      pageLabels.set(row.unit, row.text);
      continue;
    }
    const at = place(row.unit, row.field);
    texts.set(at, row.text);
    const ranges = JSON.parse(row.ranges) as UnitRange[];
    if (ranges.length > 0) marked.push({ at, text: row.text, ranges });
  }
  const rangesAt = queryRanges(db, query, marked);
  return units.map((_, unit) => ({
    pageLabel: pageLabels.get(unit) ?? null,
    fields: MARK_FIELDS.flatMap((field): MarkedField[] => {
      const at = place(unit, field);
      const text = texts.get(at);
      if (text === undefined) return [];
      return [{ field, text, ranges: rangesAt.get(at) ?? [] }];
    }),
  }));
}

export function textMarks(
  db: ZoteroDatabase,
  texts: readonly string[],
  query: UnitQuery,
): UnitRange[][] {
  const marked = db
    .all<{ at: number; ranges: string }>(
      sql`select key as at, ${anyRanges(sql`value`, markForms(query))} as ranges
        from json_each(${JSON.stringify(texts)})`,
    )
    .map(({ at, ranges }) => ({
      at: String(at),
      text: texts[at]!,
      ranges: JSON.parse(ranges) as UnitRange[],
    }));
  const rangesAt = queryRanges(db, query, marked);
  return texts.map((_, at) => rangesAt.get(String(at)) ?? []);
}

interface MarkForm {
  readonly word: string;
  readonly tokens: string;
  readonly prefix: boolean;
  readonly inside: number | null;
}

const markForms = (query: UnitQuery): MarkForm[] =>
  query.positive
    .flat()
    .flatMap(({ text, tokens, prefix, inside, joined: whole }) => [
      {
        word: text.replaceAll(WHITESPACE, RUN_JOINER),
        tokens: joined(tokens),
        prefix,
        inside,
      },
      ...(whole === null
        ? []
        : [{ word: whole, tokens: whole, prefix, inside: null }]),
    ]);

/** One call has one `inside` for all its words, so it also gives ranges inside a word for a form that does not match there. With several forms, `termRanges` reads each marked word again, each form with its own `inside`. */
const anyRanges = (text: Sql, forms: readonly MarkForm[]): Sql =>
  sql`zot_highlight(${text}, ${forms.map(({ word }) => word).join(" ")}, ${forms.find(({ inside }) => inside !== null)?.inside ?? null})`;

function queryRanges(
  db: ZoteroDatabase,
  query: UnitQuery,
  marked: readonly MarkedText[],
): Map<string, UnitRange[]> {
  const forms = markForms(query);
  const found = termRanges(db, forms, marked);
  const texts = new Map(marked.map(({ at, text }) => [at, text]));
  const markedText = ({ at, range: [start, end] }: TermRange) =>
    texts.get(at)!.slice(start, end);
  const checked = found.filter(({ term }) => !forms[term]!.prefix);
  const tokens = unitTokens(db, checked.map(markedText));
  const exact = new Map(
    checked.map((match, index) => [
      match,
      exactRanges(
        { range: match.range, text: markedText(match), tokens: tokens[index]! },
        forms[match.term]!.tokens,
      ),
    ]),
  );
  return new Map(
    Array.from(
      Map.groupBy(found, ({ at }) => at),
      ([at, matches]) => [
        at,
        mergedRanges(
          matches.flatMap((match) => exact.get(match) ?? [match.range]),
        ),
      ],
    ),
  );
}

interface MarkedText {
  readonly at: string;
  readonly text: string;
  readonly ranges: readonly UnitRange[];
}

function termRanges(
  db: ZoteroDatabase,
  forms: readonly MarkForm[],
  marked: readonly MarkedText[],
): TermRange[] {
  if (forms.length === 1)
    return marked.flatMap(({ at, ranges }) =>
      ranges.map((range) => ({ at, term: 0, range })),
    );
  const spans = marked.flatMap(({ at, text, ranges }) =>
    tokenSpans(text, ranges).map(([offset, end]) => ({
      at,
      offset,
      text: text.slice(offset, end),
    })),
  );
  return readTermRanges(
    db,
    spans.map(({ text }) => text),
    forms,
  ).flatMap(({ span, term, ranges }) => {
    const { at, offset } = spans[span]!;
    return (JSON.parse(ranges) as UnitRange[]).map(
      ([start, end]): TermRange => ({
        at,
        term,
        range: [start + offset, end + offset],
      }),
    );
  });
}
