import type { YearCount } from "#worker/item-query/value-counts.ts";

import { regex } from "@zotlit/config/regex";
import type { YearSpan } from "@zotlit/shared/search-string";
import { parseYearSpan } from "@zotlit/shared/search-string";

export interface SpanCount {
  readonly span: YearSpan;
  readonly papers: number;
}

export interface TypedSpan extends SpanCount {
  readonly form:
    | "year"
    | "from"
    | "until"
    | "between"
    | "decade"
    | "century"
    /** The start of a span whose last year the person types next. */
    | "open";
  /** True when the person typed the later year first. */
  readonly swapped: boolean;
}

export type YearHint = "example" | "last-year" | "four-digits";

export interface TypedYears {
  readonly rows: readonly TypedSpan[];
  readonly hint: YearHint | null;
  /** True when Enter takes the first row: the typed text is not yet the span that the row writes. */
  readonly completes: boolean;
}

export interface QuickSpan extends SpanCount {
  readonly form: "decade" | "this-year" | "last-years" | "before";
  /** The decade, the number of years, or the year that the name of the span has. */
  readonly number: number;
}

/** The years of the chart, both ends in it. */
export interface YearAxis {
  readonly from: number;
  readonly to: number;
}

const PART = regex("^(?:(?<century>\\d{2})|(?<decade>\\d{3}))$", "u");
const OPEN_END = regex("^(?<from>\\d{4})\\.\\.(?<last>\\d{0,3})$", "u");
const WHOLE = regex("^(?:\\d{4})?(?:\\.\\.)?(?:\\d{4})?$", "u");

/** The text of a span as a search takes it: 2019, 2015..2019, 2015.. or ..1990. */
export function spanText({ from, to }: YearSpan): string {
  return from === to ? String(from ?? "") : `${from ?? ""}..${to ?? ""}`;
}

export const inSpan = (year: number, { from, to }: YearSpan) =>
  year >= (from ?? Number.NEGATIVE_INFINITY) &&
  year <= (to ?? Number.POSITIVE_INFINITY);

/** True when a bar has a year of the span. */
export const meetsSpan = (bar: YearAxis, { from, to }: YearSpan) =>
  bar.from <= (to ?? Number.POSITIVE_INFINITY) &&
  bar.to >= (from ?? Number.NEGATIVE_INFINITY);

export const papersIn = (years: readonly YearCount[], span: YearSpan) =>
  years
    .filter(({ year }) => inSpan(year, span))
    .reduce(
      (sum, { papers, earlier = [] }) =>
        sum + papers - earlier.filter((year) => inSpan(year, span)).length,
      0,
    );

/** True when a year with a paper starts with the typed text, the .. of a span with no first year left out. */
export const startsYear = (typed: string, years: readonly YearCount[]) =>
  years.some(({ year }) => String(year).startsWith(typed.replace("..", "")));

export function typedYears(
  typed: string,
  years: readonly YearCount[],
): TypedYears {
  const row = (
    form: TypedSpan["form"],
    from: number | null,
    to: number | null,
  ): TypedSpan => {
    const span = { from, to };
    return { form, span, papers: papersIn(years, span), swapped: false };
  };
  const { century, decade } = PART.exec(typed)?.groups ?? {};
  if (century !== undefined || decade !== undefined) {
    const length = century === undefined ? 10 : 100;
    const start = Number(century ?? decade) * length;
    const form = century === undefined ? "decade" : "century";
    return {
      rows: [row(form, start, start + length - 1)],
      hint: null,
      completes: true,
    };
  }
  const open = OPEN_END.exec(typed)?.groups;
  if (open !== undefined)
    return {
      rows: [row("from", Number(open.from), null)],
      hint: typed.endsWith("..") ? "last-year" : "four-digits",
      completes: false,
    };
  const span = WHOLE.test(typed) ? parseYearSpan(typed) : null;
  if (span === null) return { rows: [], hint: "example", completes: false };
  const { from, to } = span;
  if (from === to)
    return {
      rows: [
        row("year", from, from),
        row("from", from, null),
        row("until", null, from),
        row("open", from, null),
      ],
      hint: null,
      completes: false,
    };
  if (from === null)
    return { rows: [row("until", null, to)], hint: null, completes: false };
  const swapped = spanText(span) !== typed;
  return {
    rows: [{ ...row("between", from, to), swapped }],
    hint: null,
    completes: swapped,
  };
}

const DECADE = 10;
const decadeOf = (year: number) => Math.floor(year / DECADE) * DECADE;

/** The decades when the papers have two to four of them, else the last years. A span with no paper finds nothing and one with all papers narrows nothing, so both are left out. */
export function quickSpans(
  years: readonly YearCount[],
  thisYear: number,
): readonly QuickSpan[] {
  const total = papersIn(years, { from: null, to: null });
  const decades = [...new Set(years.map(({ year }) => decadeOf(year)))];
  const spans: readonly Omit<QuickSpan, "papers">[] =
    decades.length >= 2 && decades.length <= 4
      ? decades.toReversed().map((decade) => ({
          form: "decade",
          number: decade,
          span: { from: decade, to: decade + DECADE - 1 },
        }))
      : [
          {
            form: "this-year",
            number: thisYear,
            span: { from: thisYear, to: thisYear },
          },
          ...[5, 10].map((count) => ({
            form: "last-years" as const,
            number: count,
            span: { from: thisYear - count + 1, to: null },
          })),
          { form: "before", number: 2000, span: { from: null, to: 1999 } },
        ];
  return spans
    .map((each) => ({ ...each, papers: papersIn(years, each.span) }))
    .filter(({ papers }) => papers > 0 && papers < total);
}

const SHORTEST_AXIS = 10;

/** The first year to the last year with a paper, and ten years at least. Null when all papers are of one year. */
export function yearAxis(years: readonly YearCount[]): YearAxis | null {
  const from = years.at(0)?.year;
  const to = years.at(-1)?.year;
  if (from === undefined || to === undefined || from === to) return null;
  return { from: Math.min(from, to - SHORTEST_AXIS + 1), to };
}

const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000];
const lengthOf = ({ from, to }: YearAxis) => to - from + 1;

const stepFor = (axis: YearAxis, most: number) =>
  STEPS.find((step) => lengthOf(axis) / step <= most) ?? 1000;

export interface YearBar extends SpanCount {
  readonly span: YearAxis;
  /** The part of the highest bar, 0 to 1. A square root keeps a year with few papers in view. */
  readonly height: number;
}

const MOST_BARS = 130;

/** The bars of the chart: one for each year, or for a few years when the axis is long. */
export function yearBars(
  years: readonly YearCount[],
  axis: YearAxis,
): readonly YearBar[] {
  const step = stepFor(axis, MOST_BARS);
  const byBar = Map.groupBy(
    years,
    ({ year }) => axis.from + Math.floor((year - axis.from) / step) * step,
  );
  const bars = Array.from(byBar, ([from, own]) => {
    const span = { from, to: Math.min(from + step - 1, axis.to) };
    return { span, papers: papersIn(own, span) };
  });
  const most = Math.max(...bars.map(({ papers }) => papers));
  return bars.map((bar) => ({ ...bar, height: Math.sqrt(bar.papers / most) }));
}

export function yearTicks(axis: YearAxis): readonly number[] {
  const step = stepFor(axis, 5);
  const first = Math.ceil(axis.from / step) * step;
  return Array.from(
    { length: Math.floor((axis.to - first) / step) + 1 },
    (_, at) => first + at * step,
  );
}

/** The two ends of the years that the keys or a drag choose, in any order: `at` moves, and `anchor` stays while Shift or the drag extends the span. */
export interface YearCursor {
  readonly anchor: number;
  readonly at: number;
}

const inAxis = (year: number, { from, to }: YearAxis) =>
  Math.min(to, Math.max(from, year));

/** The cursor of a chosen span, else at the last year. */
export const cursorOf = (
  span: YearSpan | null,
  axis: YearAxis,
): YearCursor => ({
  anchor: inAxis(span === null ? axis.to : (span.from ?? axis.from), axis),
  at: inAxis(span?.to ?? axis.to, axis),
});

export const cursorSpan = ({ anchor, at }: YearCursor): YearSpan => ({
  from: Math.min(anchor, at),
  to: Math.max(anchor, at),
});

const YEAR_KEYS: ReadonlyMap<string, (at: number, axis: YearAxis) => number> =
  new Map([
    ["ArrowLeft", (at) => at - 1],
    ["ArrowRight", (at) => at + 1],
    ["PageUp", (at) => at + DECADE],
    ["PageDown", (at) => at - DECADE],
    ["Home", (_, { from }) => from],
    ["End", (_, { to }) => to],
  ]);

/** The cursor after a key: Shift keeps the other end of the span. Null for a key that the chart does not use. */
export function moveYear(
  { anchor, at }: YearCursor,
  { key, shiftKey }: { readonly key: string; readonly shiftKey: boolean },
  axis: YearAxis,
): YearCursor | null {
  const move = YEAR_KEYS.get(key);
  if (!move) return null;
  const next = inAxis(move(at, axis), axis);
  return { anchor: shiftKey ? anchor : next, at: next };
}
