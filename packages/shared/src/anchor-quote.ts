import type { PdfLocator, TextQuote } from "./anchor.ts";
import { foldVariants, matchKey, unitFrom } from "./text-norm.ts";

/** On each side of the text, in units of `matchKey`. */
const CONTEXT_UNITS = 32;
/** For a text that repeats, such as a licence or a reference. On 30 papers and books, 256 leaves 16% more links with two places, and 512 leaves 10% fewer. */
const MOST_CONTEXT_UNITS = 384;
const CONTEXT_STEP = 16;

const MOST_GAPS_READER_CROSSES = 1;

export interface LeftOutLine {
  readonly insertAt: number;
  readonly textWithSpace: string;
}

export const leftOutIn = (
  leftOut: readonly LeftOutLine[],
  [from, to]: readonly [from: number, to: number],
): LeftOutLine[] =>
  leftOut
    .filter(({ insertAt }) => insertAt >= from && insertAt <= to)
    .map((line) => ({ ...line, insertAt: line.insertAt - from }));

export const withLeftOut = (
  text: string,
  leftOut: readonly LeftOutLine[],
): string =>
  leftOut
    .map(
      (line, at) =>
        text.slice(leftOut[at - 1]?.insertAt ?? 0, line.insertAt) +
        line.textWithSpace,
    )
    .join("") + text.slice(leftOut.at(-1)?.insertAt ?? 0);

/** `context` grows until the text around the range is one time in `nearby`. */
function contextUnits(
  folded: string,
  [first, last]: readonly [first: number, last: number],
  nearby: string,
): number {
  const isRepeated = (units: number) => {
    const text = folded.slice(Math.max(0, first - units), last + units);
    const at = nearby.indexOf(text);
    return at !== -1 && nearby.includes(text, at + 1);
  };
  for (
    let units = CONTEXT_UNITS;
    units <= MOST_CONTEXT_UNITS;
    units += CONTEXT_STEP
  )
    if (!isRepeated(units)) return units;
  return CONTEXT_UNITS;
}

/** `text` is the text of the page, or as much of it as the writer has. It can go on with the next page after `pageEnd`. */
export function quoteAt(
  text: string,
  [start, end]: readonly [start: number, end: number],
  {
    leftOut = [],
    pageEnd = text.length,
    nearby = "",
  }: {
    readonly leftOut?: readonly LeftOutLine[];
    readonly pageEnd?: number;
    /** The `foldedKey` of the page and the pages around it, with their running heads. */
    readonly nearby?: string;
  } = {},
): { readonly quote: TextQuote } & Required<Pick<PdfLocator, "at">> {
  const page = withLeftOut(text, leftOut);
  const placeOnPage = (place: number) =>
    leftOut.reduce(
      (sum, line) =>
        line.insertAt <= place ? sum + line.textWithSpace.length : sum,
      place,
    );
  const from = placeOnPage(start);
  const to = end > start ? placeOnPage(end - 1) + 1 : from;
  const isHeadOfNextPage = (line: LeftOutLine) => line.insertAt === pageEnd + 1;
  const gaps = new Set(
    leftOut
      .filter(({ insertAt }) => insertAt > start && insertAt < end)
      .map((line) => (isHeadOfNextPage(line) ? pageEnd : line.insertAt)),
  );
  const key = matchKey(page);
  const units = key.text.length;
  const pageUnits = unitFrom(key, placeOnPage(pageEnd));
  const first = unitFrom(key, from);
  const last = unitFrom(key, to);
  const context = contextUnits(foldVariants(key.text), [first, last], nearby);
  return {
    quote: {
      exact:
        gaps.size > MOST_GAPS_READER_CROSSES
          ? page.slice(from, to)
          : text.slice(start, end),
      prefix: page.slice(
        key.sourceStart[Math.max(0, first - context)] ?? from,
        from,
      ),
      suffix: page.slice(
        to,
        key.sourceEnd[Math.min(units, last + context) - 1] ?? to,
      ),
    },
    at: pageUnits === 0 ? 0 : first / pageUnits,
  };
}
