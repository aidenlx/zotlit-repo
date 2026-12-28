import type { DurableAnchor, PdfLocator, TextQuote } from "./anchor.ts";
import { wholePage } from "./anchor.ts";
import type { TextRange } from "./passage-length.ts";
import { startOf, widenOverPageEnd, widenWithin } from "./passage-length.ts";
import { foldVariants, matchKey, unitFrom } from "./text-norm.ts";

export interface LeftOutLine {
  readonly insertAt: number;
  readonly textWithSpace: string;
}

export interface PassageSource {
  /** Null only when the MD5 of the file cannot be known. */
  readonly md5: string | null;
  readonly pageIndex: number;
  readonly text: string;
  /** The place in `text` of the page break, which is one character, when the text goes on with the next page. */
  readonly pageEnd?: number;
  /** The printed lines that `text` does not have, such as a running head. */
  readonly leftOut?: readonly LeftOutLine[];
  /** The `foldedKey` of the page and the pages around it. A text that it has two times gets more context. */
  readonly nearbyKey?: string;
}

export type Passage =
  | { readonly all: TextRange }
  | { readonly startOf: TextRange }
  | { readonly words: TextRange; readonly sentences: readonly TextRange[] };

/** The anchor of the whole page when the passage has only white space and hyphens. */
export function passageAnchor(
  {
    md5,
    pageIndex,
    text,
    pageEnd = text.length,
    leftOut = [],
    nearbyKey = "",
  }: PassageSource,
  passage: Passage,
): DurableAnchor<PdfLocator> {
  const range = withoutSpaceAtEnds(text, rangeOf(passage));
  const isOnNextPage = range[0] > pageEnd;
  const page: TextRange = isOnNextPage
    ? [pageEnd + 1, text.length]
    : [0, pageEnd];
  const quoted = quotedRange(text, passage, { range, page });
  const shown: TextRange = [
    page[0],
    quoted[1] > page[1] ? text.length : page[1],
  ];
  const found = quoteAt(text.slice(...shown), shifted(quoted, -page[0]), {
    leftOut: leftOutIn(leftOut, shown),
    pageEnd: page[1] - page[0],
    nearbyKey,
    isStart: "startOf" in passage,
  });
  const ownPage = pageIndex + Number(isOnNextPage);
  if (found === null) return wholePage(ownPage);
  return {
    ...found.quote,
    hint: {
      kind: "pdf",
      pageIndex: ownPage,
      ...(range[1] > page[1] && { endPageIndex: ownPage + 1 }),
      // The text can have only the start of the next page.
      ...(!isOnNextPage && { at: found.at }),
      ...(md5 !== null && { md5 }),
    },
  };
}

function rangeOf(passage: Passage): TextRange {
  if ("all" in passage) return passage.all;
  return "startOf" in passage ? passage.startOf : passage.words;
}

const shifted = ([start, end]: TextRange, by: number): TextRange => [
  start + by,
  end + by,
];

function withoutSpaceAtEnds(text: string, [start, end]: TextRange): TextRange {
  const own = text.slice(start, end);
  return own.trim() === ""
    ? [start, start]
    : [end - own.trimStart().length, start + own.trimEnd().length];
}

function quotedRange(
  text: string,
  passage: Passage,
  { range, page }: { readonly range: TextRange; readonly page: TextRange },
): TextRange {
  if ("all" in passage) return range;
  if ("startOf" in passage) return startOf(text, range);
  const [start, end] = range;
  if (end > page[1]) return widenOverPageEnd(text, range, page[1]);
  const own = passage.sentences.filter(
    ([from, to]) => from < end && to > start,
  );
  return widenWithin(text, range, [
    Math.max(own[0]?.[0] ?? start, page[0]),
    Math.min(own.at(-1)?.[1] ?? end, page[1]),
  ]);
}

export const leftOutIn = (
  leftOut: readonly LeftOutLine[],
  [from, to]: TextRange,
): LeftOutLine[] =>
  leftOut
    .filter(({ insertAt }) => insertAt >= from && insertAt <= to)
    .map((line) => ({ ...line, insertAt: line.insertAt - from }));

const withLeftOut = (text: string, leftOut: readonly LeftOutLine[]): string =>
  leftOut
    .map(
      (line, at) =>
        text.slice(leftOut[at - 1]?.insertAt ?? 0, line.insertAt) +
        line.textWithSpace,
    )
    .join("") + text.slice(leftOut.at(-1)?.insertAt ?? 0);

/** On each side of the text, in units of `matchKey`. */
const CONTEXT_UNITS = 32;
const MOST_CONTEXT_UNITS = 384;
const CONTEXT_STEP = 16;

function contextUnits(
  folded: string,
  [first, last]: TextRange,
  nearbyKey: string,
): number {
  const isRepeated = (units: number) => {
    const text = folded.slice(Math.max(0, first - units), last + units);
    const at = nearbyKey.indexOf(text);
    return at !== -1 && nearbyKey.includes(text, at + 1);
  };
  for (
    let units = CONTEXT_UNITS;
    units <= MOST_CONTEXT_UNITS;
    units += CONTEXT_STEP
  )
    if (!isRepeated(units)) return units;
  return CONTEXT_UNITS;
}

const SHORTEST_CLEAR_CHARACTERS = 8;

const isOneTimeIn = (text: string, part: string): boolean =>
  text.indexOf(part) === text.lastIndexOf(part);

const MOST_GAPS_READER_CROSSES = 1;

const onOneLine = (text: string): string => text.replaceAll(/\s+/gu, " ");

function quoteAt(
  text: string,
  [start, end]: TextRange,
  {
    leftOut,
    pageEnd,
    nearbyKey,
    isStart,
  }: Required<Pick<PassageSource, "leftOut" | "pageEnd" | "nearbyKey">> & {
    readonly isStart: boolean;
  },
): { readonly quote: TextQuote; readonly at: number } | null {
  const page = withLeftOut(text, leftOut);
  const placeOnPage = (place: number) =>
    leftOut.reduce(
      (sum, line) =>
        line.insertAt <= place ? sum + line.textWithSpace.length : sum,
      place,
    );
  const from = placeOnPage(start);
  const to = placeOnPage(end - 1) + 1;
  const key = matchKey(page);
  const units: TextRange = [unitFrom(key, from), unitFrom(key, to)];
  const [first, last] = units;
  if (first >= last) return null;
  const isHeadOfNextPage = (line: LeftOutLine) => line.insertAt === pageEnd + 1;
  const gaps = new Set(
    leftOut
      .filter(({ insertAt }) => insertAt > start && insertAt < end)
      .map((line) => (isHeadOfNextPage(line) ? pageEnd : line.insertAt)),
  );
  const exact =
    !isStart && gaps.size > MOST_GAPS_READER_CROSSES
      ? withoutHyphenAt(page, [from, to], placeOnPage(pageEnd))
      : withoutHyphenAt(text, [start, end], pageEnd);
  const folded = foldVariants(key.text);
  const context =
    isStart &&
    end <= pageEnd &&
    exact.replaceAll(/\s/gu, "").length >= SHORTEST_CLEAR_CHARACTERS &&
    isOneTimeIn(folded, folded.slice(first, last))
      ? 0
      : contextUnits(folded, units, nearbyKey);
  return {
    quote: {
      exact: onOneLine(exact),
      prefix: onOneLine(
        page.slice(key.sourceStart[Math.max(0, first - context)], from),
      ),
      suffix: onOneLine(
        page.slice(
          to,
          key.sourceEnd[Math.min(key.text.length, last + context) - 1],
        ),
      ),
    },
    at: first / unitFrom(key, placeOnPage(pageEnd)),
  };
}

/** In place of a page break: the page end divides a word. */
export const PAGE_BREAK_IN_WORD = "\u{ad}";

const withoutHyphenAt = (
  text: string,
  [start, end]: TextRange,
  pageEnd: number,
): string =>
  start < pageEnd && pageEnd < end && text[pageEnd] === PAGE_BREAK_IN_WORD
    ? text.slice(start, pageEnd) + text.slice(pageEnd + 1, end)
    : text.slice(start, end);
