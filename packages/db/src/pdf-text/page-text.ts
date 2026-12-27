import type { LineFacts, PageFacts } from "#pdf-record/index.ts";
import type { UnitRange } from "#search/unit-search.ts";

import { regex } from "@zotlit/config/regex";
import type { LeftOutLine } from "@zotlit/shared/anchor-quote";
import { lineJoin, UNSPACED } from "@zotlit/shared/text-norm";

import type { EdgeLine, SeenPage } from "./page-edges.ts";
import {
  asSeen,
  edgeLines,
  endLines,
  isOnlyNumber,
  marginLines,
} from "./page-edges.ts";
import type { PrintedLabel } from "./page-label.ts";
import { seamBetween } from "./page-seam.ts";
import type { PageSource } from "./page-source.ts";
import { holdLast, mapInSteps } from "./page-source.ts";

import { UNIT_PHRASE_TOKENS } from "#search/unit-limits.ts";

/** The version of what the page index stores: `pageLines`, `pageBody`, `indexedPage` and the printed labels. An index of another version is made again from the records. */
export const PAGE_RULES_VERSION = 1;

/** The words on each side of a page end that hold each phrase over it that a search can have: a word has one token or more. */
const SEAM_WORDS = UNIT_PHRASE_TOKENS;

export interface PageText {
  readonly text: string;
  readonly nextStart: number;
}

/** Found with all pages of the file at hand, as places of lines on one page. */
export interface PageLines {
  /** The running heads, the running feet, the page numbers and the stamps in the margin. */
  readonly furniture: readonly number[];
  /** The lines whose last hyphen stays, such as "self-" before "report". */
  readonly hyphens: readonly number[];
  /** The first line of the text that comes from the page before. The lines above it, such as a caption, are no part of that text. Null when no text comes from there. */
  readonly runsInAt: number | null;
  /** The last line of the text that goes on at the next page. The lines below it, such as a footnote, are no part of that text. Null when no text goes on there. */
  readonly runsOnAt: number | null;
}

export interface PageWithLines {
  readonly page: PageFacts;
  readonly lines: PageLines;
}

interface Line extends LineFacts {
  readonly place: number;
}

const linesOf = (page: PageFacts | undefined): Line[] =>
  page?.status === "read"
    ? page.lines.map((line, place) => ({ ...line, place }))
    : [];

/** In points. A head keeps its distance from the top on a page of another size, and a foot from the bottom. Each limit of the rules for heads, feet and stamps was changed alone on 1,078 labelled pages: here, 6 misses a head or a foot on 1 more page, 10 gives the same result as 8, and 12 takes out 4 more lines of content. On all pages of the library, 10 takes out 62 more lines than 8. */
const HEAD_HEIGHT_CHANGE = 8;

const isAtSameHeight = (line: EdgeLine, other: EdgeLine) =>
  Math.min(
    Math.abs(line.fromTop - other.fromTop),
    Math.abs(line.fromBottom - other.fromBottom),
  ) <= HEAD_HEIGHT_CHANGE;

/** In points. On the labelled pages, 0.5 misses a head or a foot on 2 more pages, 2 gives the same result as 1, and 3 takes out 2 more lines of content. On all pages of the library, 2 takes out 67 more lines than 1, most of them parts of figures such as "(a)". */
const HEAD_FONT_SIZE_CHANGE = 1;

/** The lines whose numbers can go up with the pages. On a page that shows its page number, a number that goes up at another height is that of a table, a figure or a note. Each line at the height of the page number counts, because a collection prints the page of the paper beside its own page number. */
function countingLines(
  lines: readonly EdgeLine[],
  pageNumber: number | null,
): readonly EdgeLine[] {
  const withPageNumber = lines.filter(({ numbers }) =>
    numbers.some((number) => number === pageNumber),
  );
  return withPageNumber.length === 0
    ? lines
    : lines.filter(
        (line) =>
          line.hasRomanNumber ||
          withPageNumber.some((other) => isAtSameHeight(line, other)),
      );
}

const isPageNumber = (line: EdgeLine, pageNumber: number | null) =>
  isOnlyNumber(line) && !line.hasRomanNumber && line.numbers[0] === pageNumber;

/** Each chapter can have its own running head. On the labelled pages, 4 and 5 give the same result as 6, and 12 takes out 5 more lines of content. */
const NEAR_PAGES = 6;

const NEAR_DISTANCES = Array.from(
  { length: 2 * NEAR_PAGES + 1 },
  (_, at) => at - NEAR_PAGES,
).filter((distance) => distance !== 0);

/** On the labelled pages, 1 takes out 16 more lines of content, and 3 misses a head or a foot on 1 more page. */
const ENOUGH_REPEATS = 2;

interface PageNumbers {
  readonly page: number;
  readonly numbers: readonly (number | null)[];
}

/** In a file with two paper pages on each page, the number goes up by two for each page. */
function pageNumberChange(
  { page, numbers }: PageNumbers,
  distance: number,
): number {
  const here = numbers[page] ?? null;
  const there = numbers[page + distance] ?? null;
  return here === null || there === null ? distance : there - here;
}

type LinesAt = (page: number) => readonly EdgeLine[];

/** Left and right pages can have different heads, so one repeat on a page of the same side is enough. Without this, a head or a foot stays on 18 more labelled pages. */
function isRunning(
  line: EdgeLine,
  {
    isCounting,
    ...pageNumbers
  }: PageNumbers & { readonly isCounting: boolean },
  linesAt: LinesAt,
): boolean {
  const repeats = NEAR_DISTANCES.filter((distance) =>
    linesAt(pageNumbers.page + distance).some(
      (other) =>
        line.words === other.words &&
        isAtSameHeight(line, other) &&
        Math.abs(line.fontSize - other.fontSize) <= HEAD_FONT_SIZE_CHANGE &&
        line.numbers.every((number, at) => {
          const change = other.numbers[at]! - number;
          return (
            change === 0 ||
            (isCounting && change === pageNumberChange(pageNumbers, distance))
          );
        }),
    ),
  );
  return (
    repeats.length >= ENOUGH_REPEATS ||
    repeats.some((distance) => distance % 2 === 0)
  );
}

/** A share of the page width. On the labelled pages, 0.06 misses 4 more of the 78 stamps, and 0.1 takes out 9 more lines of content, most of them in figures. On other pages, 0.07 misses the arXiv stamp of 11 PDFs. */
const SIDE_MARGIN = 0.08;

/** The places of the lines that run along a side of the page, such as "Downloaded from". */
function sideStamps({ view: [left, , right], lines }: SeenPage): number[] {
  const margin = SIDE_MARGIN * (right - left);
  return lines.flatMap(({ box, isUpright }, place) =>
    !isUpright && (box[2] < left + margin || box[0] > right - margin)
      ? [place]
      : [],
  );
}

const NO_EDGES = { edges: [], ends: [] };

function furnitureFinder(
  pages: PageSource,
  numbers: readonly (number | null)[],
): (page: number) => number[] {
  const readPage = holdLast(NEAR_DISTANCES.length + 1, (page) => {
    const seenPage = asSeen(pages.at(page));
    const edges = edgeLines(seenPage);
    return { seenPage, edges, ends: endLines(edges) };
  });
  const near = (page: number) => (page in numbers ? readPage(page) : NO_EDGES);
  const edgesAt: LinesAt = (page) => near(page).edges;
  const endsAt: LinesAt = (page) => near(page).ends;
  return (page) => {
    const { seenPage, edges, ends } = readPage(page);
    const pageNumber = numbers[page]!;
    const counting = countingLines(edges, pageNumber);
    const isRunningIn = (line: EdgeLine, linesAt: LinesAt) =>
      isRunning(
        line,
        { page, numbers, isCounting: counting.includes(line) },
        linesAt,
      );
    const heads = ends.filter(
      (line) => isPageNumber(line, pageNumber) || isRunningIn(line, endsAt),
    );
    const isOfBand = (line: EdgeLine) =>
      ends.includes(line) ? heads.includes(line) : isRunningIn(line, edgesAt);
    // A head or a foot can have more than EDGE_LINES lines.
    const bands = marginLines(edges).flatMap((lines) => {
      const bandEnd = lines.findIndex((line) => !isOfBand(line));
      return bandEnd === -1 ? lines : lines.slice(0, bandEnd);
    });
    return [
      ...new Set([
        ...[...heads, ...bands].map(({ place }) => place),
        ...sideStamps(seenPage),
      ]),
    ].toSorted((a, b) => a - b);
  };
}

const NON_BREAKING_HYPHEN_AT_END = /\u{2011}$/u;

function beforeHyphen({ text, hyphenDropped }: Line): string | null {
  if (hyphenDropped) return text;
  return NON_BREAKING_HYPHEN_AT_END.test(text) ? text.slice(0, -1) : null;
}

const bodyLines = (
  lines: readonly Line[],
  furniture: readonly number[],
): Line[] => lines.filter(({ place }) => !furniture.includes(place));

const LAST_LETTERS = /[\p{L}\p{M}]+$/u;
const FIRST_LETTERS = /^[\p{L}\p{M}]+/u;

interface Spelling {
  readonly words: ReadonlyMap<string, number>;
  readonly compounds: ReadonlyMap<string, number>;
  readonly firstParts: ReadonlySet<string>;
  readonly lastParts: ReadonlySet<string>;
}

const OTHER_HYPHENS = /[\u{2010}\u{2011}]/gu;
const WRITTEN_WORD = /[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu;

/** The paper does not write the parts of a divided word as words, so the count leaves them out. */
function wordCounter() {
  const words = new Map<string, number>();
  const compounds = new Map<string, number>();
  const firstParts = new Set<string>();
  const lastParts = new Set<string>();
  const count = (counts: Map<string, number>, key: string) =>
    counts.set(key, (counts.get(key) ?? 0) + 1);
  let divided = false;
  const withoutDividedWords = (line: Line): string => {
    const start = beforeHyphen(line);
    const text = start?.replace(LAST_LETTERS, "") ?? line.text;
    const own = divided ? text.replace(FIRST_LETTERS, "") : text;
    divided = start !== null;
    return own;
  };
  return {
    spelling: { words, compounds, firstParts, lastParts } satisfies Spelling,
    countNextPage: (lines: readonly Line[]): void => {
      const text = lines
        .map(withoutDividedWords)
        .join("\n")
        .toLowerCase()
        .replaceAll(OTHER_HYPHENS, "-");
      for (const word of text.match(WRITTEN_WORD) ?? []) {
        if (!word.includes("-")) {
          count(words, word);
          continue;
        }
        const parts = word.split("-");
        for (const [at, part] of parts.slice(1).entries()) {
          const before = parts[at]!;
          count(compounds, `${before}-${part}`);
          firstParts.add(before);
          lastParts.add(part);
        }
      }
    },
  };
}

const LOWER_CASE_START = /^\p{Ll}/u;

/** "inter-group" alone does not make "inter-action" a compound: "action" must also be a word of the paper. */
const hasPartsOfCompounds = (
  { words, firstParts, lastParts }: Spelling,
  first: string,
  last: string,
): boolean => lastParts.has(last) || (firstParts.has(first) && words.has(last));

interface DividedWord {
  readonly place: number;
  readonly first: string | undefined;
  readonly last: string | undefined;
  readonly restIsLowerCase: boolean;
}

function dividedWord(
  line: Line,
  next: Line | undefined,
): DividedWord | undefined {
  const start = beforeHyphen(line);
  if (start === null || next === undefined) return undefined;
  return {
    place: line.place,
    first: LAST_LETTERS.exec(start)?.[0].toLowerCase(),
    last: FIRST_LETTERS.exec(next.text)?.[0].toLowerCase(),
    restIsLowerCase: LOWER_CASE_START.test(next.text),
  };
}

function isCompound(
  spelling: Spelling,
  { first, last, restIsLowerCase }: DividedWord,
): boolean {
  // One side has no letter, as in "COVID-19" or "12-month".
  if (first === undefined || last === undefined) return true;
  const compound = spelling.compounds.get(`${first}-${last}`) ?? 0;
  const whole = spelling.words.get(first + last) ?? 0;
  if (compound !== whole) return compound > whole;
  // The counts are equal. A capital keeps the hyphen ("Smith-Jones"); else the other compounds of the paper decide.
  return !restIsLowerCase || hasPartsOfCompounds(spelling, first, last);
}

export function* pageLines(
  pages: PageSource,
  labelOfEachPage: readonly (PrintedLabel | null)[],
): Generator<void, PageLines[]> {
  const { length: pageCount } = labelOfEachPage;
  const furnitureOn = holdLast(
    2,
    furnitureFinder(
      pages,
      labelOfEachPage.map((label) => label?.number ?? null),
    ),
  );
  const bodyAt = holdLast(2, (page) =>
    page < pageCount
      ? bodyLines(linesOf(pages.at(page)), furnitureOn(page))
      : [],
  );
  const { spelling, countNextPage } = wordCounter();
  const found = yield* mapInSteps(pageCount, (page) => {
    const lines = bodyAt(page);
    countNextPage(lines);
    const next = bodyAt(page + 1);
    const seam = seamBetween(lines, next);
    return {
      furniture: furnitureOn(page),
      seam,
      divided: lines
        .map((line, at) =>
          dividedWord(
            line,
            line.place === seam?.last
              ? next.find(({ place }) => place === seam.first)
              : (lines[at + 1] ?? next[0]),
          ),
        )
        .filter((word) => word !== undefined),
    };
  });
  return found.map(({ furniture, divided, seam }, page) => ({
    furniture,
    runsInAt: found[page - 1]?.seam?.first ?? null,
    runsOnAt: seam?.last ?? null,
    hyphens: divided
      .filter((word) => isCompound(spelling, word))
      .map(({ place }) => place),
  }));
}

const joinedLine = (
  line: Line,
  next: Line | undefined,
  {
    hyphens,
    lineEnd,
  }: {
    readonly hyphens: readonly number[];
    readonly lineEnd: (line: Line, next: Line | undefined) => string;
  },
): string => {
  const start = beforeHyphen(line);
  if (start === null) return line.text + lineEnd(line, next);
  return hyphens.includes(line.place) ? `${start}-` : start;
};

const spaceBetween = (
  { text, endsParagraph }: Line,
  next: Line | undefined,
): string =>
  endsParagraph || next === undefined ? " " : lineJoin(text, next.text);

export const PAGE_BREAK = "\n";
export const PAGE_BREAK_IN_WORD = "\u{ad}";

export interface BodyLine {
  readonly facts: LineFacts;
  /** In the body of the page: `slice(start, start + facts.text.length)`, with no hyphen that joins the line to the next one. */
  readonly start: number;
}

interface BodyWithLines {
  readonly body: string;
  readonly lines: readonly BodyLine[];
}

export function bodyWithLines(
  page: PageFacts,
  { furniture, hyphens, runsOnAt }: PageLines,
): BodyWithLines {
  let body = "";
  const lines = bodyLines(linesOf(page), furniture).map((line, at, all) => {
    const start = body.length;
    const next = all[at + 1];
    const wordStart = beforeHyphen(line);
    body +=
      wordStart !== null && line.place === runsOnAt && next !== undefined
        ? `${wordStart}- `
        : joinedLine(line, next, { hyphens, lineEnd: spaceBetween });
    return { facts: line, start };
  });
  return { body: body.replace(/ $/u, PAGE_BREAK), lines };
}

export const pageBody = (page: PageFacts, lines: PageLines): string =>
  bodyWithLines(page, lines).body;

/** A page and the next one as the text over their page end reads: the lines that it goes past, such as a footnote, count as furniture. Null when it goes past no line. */
export function pagesOverPageEnd(
  { page, lines }: PageWithLines,
  next: PageWithLines,
): readonly [PageWithLines, PageWithLines] | null {
  const { runsOnAt } = lines;
  const { runsInAt } = next.lines;
  if (runsOnAt === null || runsInAt === null) return null;
  const without = (
    { page, lines }: PageWithLines,
    isPassed: (place: number) => boolean,
  ): PageWithLines => ({
    page,
    lines: {
      ...lines,
      furniture: linesOf(page)
        .map(({ place }) => place)
        .filter((place) => isPassed(place) || lines.furniture.includes(place)),
    },
  });
  const over = [
    without({ page, lines }, (place) => place > runsOnAt),
    without(next, (place) => place < runsInAt),
  ] as const;
  const countOf = (pages: readonly PageWithLines[]) =>
    pages.reduce((sum, { lines }) => sum + lines.furniture.length, 0);
  return countOf(over) > countOf([{ page, lines }, next]) ? over : null;
}

export function leftOutLines(
  page: PageFacts,
  { furniture }: Pick<PageLines, "furniture">,
  {
    body,
    lineStarts,
  }: { readonly body: string; readonly lineStarts: readonly number[] },
): LeftOutLine[] {
  const lines = linesOf(page);
  return furniture.map((place, linesBefore) => {
    const { text } = lines[place]!;
    const insertAt = lineStarts[place - linesBefore];
    return insertAt === undefined
      ? { insertAt: body.trimEnd().length, textWithSpace: ` ${text}` }
      : { insertAt, textWithSpace: `${text} ` };
  });
}

export interface TextWithBreaks {
  readonly body: string;
  readonly leftOut: readonly LeftOutLine[];
  /** The start of each line in `body`. */
  readonly lineStarts: readonly number[];
  /** The start of the line `runsInAt` in `body`. */
  readonly runsInFrom: number | undefined;
  /** The start of the line `runsOnAt` in `body`. */
  readonly runsOnFrom: number | undefined;
  /** The page end divides the last word of the text that goes on. */
  readonly dividesWord: boolean;
}

const LINE_BREAK = "\n";
export const PARAGRAPH_BREAK = "\n\n";

/** The text over a page end is a paragraph of its own on each page. A word that the page end divides keeps its hyphen, unless `runsOnAt` tells that its rest follows. */
export function textWithBreaks(
  page: PageFacts,
  { furniture, hyphens, runsInAt, runsOnAt }: PageLines,
): TextWithBreaks {
  const lines = bodyLines(linesOf(page), furniture);
  const kept =
    runsOnAt === null
      ? [...hyphens, ...lines.slice(-1).map(({ place }) => place)]
      : hyphens;
  let text = "";
  const lineStarts = lines.map((line, at) => {
    const start = text.length;
    const next = lines[at + 1];
    const endsText =
      next !== undefined &&
      (line.place === runsOnAt || next.place === runsInAt);
    text += joinedLine(line, undefined, {
      hyphens: kept,
      lineEnd: ({ endsParagraph }) =>
        endsParagraph || endsText ? PARAGRAPH_BREAK : LINE_BREAK,
    });
    if (endsText && beforeHyphen(line) !== null) text += PARAGRAPH_BREAK;
    return start;
  });
  const body = text.trim();
  const lineAt = (place: number | null) =>
    lines.findIndex((line) => line.place === place);
  const lastLine = lineAt(runsOnAt);
  return {
    body,
    leftOut: leftOutLines(page, { furniture }, { body, lineStarts }),
    lineStarts,
    runsInFrom: lineStarts[lineAt(runsInAt)],
    runsOnFrom: lineStarts[lastLine],
    dividesWord: lastLine !== -1 && beforeHyphen(lines[lastLine]!) !== null,
  };
}

const WORD_REST = regex.as(`^[^\\s${UNSPACED}]*`, "u");
export const WORD = regex.as(`[${UNSPACED}]|[^\\s${UNSPACED}]+`, "gu");
const HAS_TOKEN = /[\p{L}\p{N}]/u;

const wordsOf = (text: string) =>
  text.matchAll(WORD).filter(([word]) => HAS_TOKEN.test(word));

function startOf(text: string): string {
  const last = wordsOf(text)
    .drop(SEAM_WORDS - 1)
    .next().value;
  return last === undefined ? text : text.slice(0, last.index + last[0].length);
}

function endOf(text: string): string {
  for (let length = SEAM_WORDS * 16; ; length *= 2) {
    const from = text.lastIndexOf(" ", Math.max(0, text.length - length)) + 1;
    const start = wordsOf(text.slice(from)).toArray().at(-SEAM_WORDS)?.index;
    if (start !== undefined) return text.slice(from + start);
    if (from === 0) return text;
  }
}

export const withNextPage = (body: string, next: string): PageText => ({
  text: body === "" ? "" : `${body}${startOf(next)}`.trimEnd(),
  nextStart: body.length,
});

export interface BodyWithNext {
  readonly body: string;
  /** The body of the next page. */
  readonly next: string;
}

/** The seam is the text around the page end, for a phrase over it. It has its own column, so that the search can drop a page that has only words of the next page. */
export interface IndexedPage {
  readonly text: string;
  readonly seam: string;
}

const seamOf = ({ body, next }: BodyWithNext): string =>
  next === "" ? "" : endOf(body) + startOf(next);

/** The rest of the word that the page end divides. */
const wordRest = ({ body, next }: BodyWithNext): string =>
  body.endsWith(PAGE_BREAK) ? "" : WORD_REST.exec(next)![0];

const LAST_WORD = /\S*$/u;

/** `overPageEnd` is the page as `pagesOverPageEnd` gives it. */
export function indexedPage(
  printed: BodyWithNext,
  overPageEnd: BodyWithNext | null,
): IndexedPage {
  // A word that the page end divides is a word of the page where it starts.
  const text = printed.body + wordRest(printed);
  if (overPageEnd === null) return { text, seam: seamOf(printed) };
  const rest = wordRest(overPageEnd);
  const dividedWord =
    rest === "" ? "" : `${LAST_WORD.exec(overPageEnd.body)![0]}${rest}`;
  return {
    text: `${text} ${dividedWord}`.trimEnd(),
    seam: `${seamOf(printed)}${PAGE_BREAK}${seamOf(overPageEnd)}`,
  };
}

export function withPageBreak(
  { text, nextStart }: PageText,
  ranges: readonly UnitRange[],
): {
  readonly text: string;
  readonly ranges: readonly UnitRange[];
  readonly end: number;
} {
  if (nextStart >= text.length) return { text, ranges, end: text.length };
  if (text[nextStart - 1] === PAGE_BREAK)
    return { text, ranges, end: nextStart - 1 };
  return {
    end: nextStart,
    text: text.slice(0, nextStart) + PAGE_BREAK_IN_WORD + text.slice(nextStart),
    ranges: ranges.map(([start, end]) => [
      start < nextStart ? start : start + 1,
      end <= nextStart ? end : end + 1,
    ]),
  };
}
