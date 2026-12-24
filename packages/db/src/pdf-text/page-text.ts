import type { LineFacts, PageFacts, ReadPage } from "#pdf-record/index.ts";
import type { UnitRange } from "#search/unit-search.ts";

import { regex } from "@zotlit/config/regex";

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
  readonly furniture: readonly number[];
  /** The lines whose last hyphen stays, such as "self-" before "report". */
  readonly hyphens: readonly number[];
}

/** So that a search does not wait for a whole book. */
export const STEP_PAGES = 50;

export function* mapInSteps<Page, Result>(
  pages: readonly Page[],
  use: (page: Page, at: number) => Result,
): Generator<void, Result[]> {
  const results: Result[] = [];
  for (const [at, page] of pages.entries()) {
    if (at % STEP_PAGES === 0) yield;
    results.push(use(page, at));
  }
  return results;
}

interface Line extends LineFacts {
  readonly place: number;
}

const linesOf = (page: PageFacts): Line[] =>
  page.status === "failed"
    ? []
    : page.lines.map((line, place) => ({ ...line, place }));

/** The lines at each end of a page that can be a head, a foot or a page number. Each limit of these rules was changed alone on 1,078 labelled pages: here, 3 misses a head or a foot on 23 more pages, and 5 takes out 8 more lines of content. */
const EDGE_LINES = 4;

interface EdgeLine {
  readonly place: number;
  readonly text: string;
  /** From the bottom of the page, as a share of its height. */
  readonly height: number;
  readonly fontSize: number;
  /** The text with "#" for each number. */
  readonly words: string;
  readonly numbers: readonly number[];
  /** A letter such as "x" can be a word too, so a Roman number is a number only on a line of its own. */
  readonly isRoman: boolean;
}

/** The 2 of "4.2" and of "10.1371/journal.pone.0105472.t002" is no page number. */
const NUMBER = /(?<!\d(?:\.[a-z]*)?)\d+/gu;

const ROMAN_NUMBER = /^[ivxlc]+$/u;

const ROMAN_DIGITS: ReadonlyMap<string, number> = new Map([
  ["i", 1],
  ["v", 5],
  ["x", 10],
  ["l", 50],
  ["c", 100],
]);

function romanValue(text: string): number {
  const digits = Array.from(text, (letter) => ROMAN_DIGITS.get(letter)!);
  return digits.reduce(
    (sum, digit, at) =>
      digit < (digits[at + 1] ?? 0) ? sum - digit : sum + digit,
    0,
  );
}

const PAGE_NUMBER = "#";

function edgeLines(page: PageFacts, atEachEnd: number): EdgeLine[] {
  if (page.status === "failed") return [];
  const [, bottom, , top] = page.view;
  const lines = page.lines
    .flatMap(({ text, box, fontSize, rotation }, place) => {
      const height = (box[3] - bottom) / (top - bottom);
      return rotation === 0 ? [{ place, text, height, fontSize }] : [];
    })
    .toSorted((a, b) => b.height - a.height);
  const ends = new Set([
    ...lines.slice(0, atEachEnd),
    ...lines.slice(-atEachEnd),
  ]);
  return Array.from(ends, (line) => {
    const text = line.text.normalize("NFKC").toLowerCase();
    if (ROMAN_NUMBER.test(text))
      return {
        ...line,
        words: PAGE_NUMBER,
        numbers: [romanValue(text)],
        isRoman: true,
      };
    return {
      ...line,
      words: text.replaceAll(NUMBER, "#").replaceAll(/\s+/gu, ""),
      numbers: Array.from(text.matchAll(NUMBER), ([number]) => Number(number)),
      isRoman: false,
    };
  });
}

/** With a fourth line, 430 labels of 45,387 pages change, some for the worse. */
const LABEL_EDGE_LINES = 3;

export const edgeTexts = (page: PageFacts): string[] =>
  edgeLines(page, LABEL_EDGE_LINES).map(({ text }) => text);

/** A page number can be at another height on the first page. The `distance` to the page of `other` is negative for a page before. */
const goesUpWithPages = (line: EdgeLine, other: EdgeLine, distance: number) =>
  line.words === PAGE_NUMBER &&
  other.numbers.includes(line.numbers[0]! + distance);

/** A share of the page height. On the labelled pages, 0.005 misses a head or a foot on 2 more pages, and 0.02 takes out 5 more lines of content. */
const HEAD_HEIGHT_CHANGE = 0.01;

/** In points. On the labelled pages, 0.5 misses a head or a foot on 2 more pages, and no limit takes out 1 more line of content. On 32,395 other pages, no limit takes out 113 more lines, most of them letters of figure parts such as "(a)". */
const HEAD_FONT_SIZE_CHANGE = 1;

/** The numbers in a running head stay the same or go up with the pages. Those of a note or a caption do not. */
const isSameHead = (line: EdgeLine, other: EdgeLine, distance: number) =>
  Math.abs(line.height - other.height) <= HEAD_HEIGHT_CHANGE &&
  Math.abs(line.fontSize - other.fontSize) < HEAD_FONT_SIZE_CHANGE &&
  line.words === other.words &&
  line.numbers.every((number, at) =>
    [0, distance].includes(other.numbers[at]! - number),
  );

/** Each chapter can have its own running head. On the labelled pages, 4 and 5 give the same result as 6, and 12 takes out 6 more lines of content. */
const NEAR_PAGES = 6;

const NEAR_DISTANCES = Array.from(
  { length: 2 * NEAR_PAGES + 1 },
  (_, at) => at - NEAR_PAGES,
).filter((distance) => distance !== 0);

/** On the labelled pages, 1 takes out 21 more lines of content, and 3 misses a head or a foot on 1 more page. */
const ENOUGH_REPEATS = 2;

/** Left and right pages can have different heads, so one repeat on a page of the same side is enough. Without this, a head or a foot stays on 18 more labelled pages. */
function isRunning(
  line: EdgeLine,
  page: number,
  edgesOfPages: readonly (readonly EdgeLine[])[],
): boolean {
  const repeats = NEAR_DISTANCES.filter((distance) =>
    edgesOfPages[page + distance]?.some(
      (other) =>
        line.isRoman === other.isRoman &&
        (goesUpWithPages(line, other, distance) ||
          isSameHead(line, other, distance)),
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
function sideStamps({ view: [left, , right], lines }: ReadPage): number[] {
  const margin = SIDE_MARGIN * (right - left);
  return lines.flatMap(({ box, rotation }, place) =>
    rotation !== 0 && (box[2] < left + margin || box[0] > right - margin)
      ? [place]
      : [],
  );
}

/** The places of the lines of each page that are a running head, a running foot, a page number or a stamp in the margin. */
function* furnitureOf(
  pages: readonly PageFacts[],
): Generator<void, number[][]> {
  const edgesOfPages = yield* mapInSteps(pages, (page) =>
    edgeLines(page, EDGE_LINES),
  );
  return yield* mapInSteps(pages, (page, at) =>
    page.status === "failed"
      ? []
      : [
          ...edgesOfPages[at]!.filter((line) =>
            isRunning(line, at, edgesOfPages),
          ).map(({ place }) => place),
          ...sideStamps(page),
        ].toSorted((a, b) => a - b),
  );
}

/** The Reader drops only "-" at a line end. */
const KEPT_HYPHEN_AT_END = /[\u{2010}\u{2011}]$/u;

function beforeHyphen({ text, hyphenDropped }: Line): string | null {
  if (hyphenDropped) return text;
  return KEPT_HYPHEN_AT_END.test(text) ? text.slice(0, -1) : null;
}

const bodyLines = (
  lines: readonly Line[],
  furniture: readonly number[],
): Line[] => lines.filter(({ place }) => !furniture.includes(place));

const LAST_LETTERS = /[\p{L}\p{M}]+$/u;
const FIRST_LETTERS = /^[\p{L}\p{M}]+/u;

/** The paper does not write the parts of a divided word as words, so the count leaves them out. */
function* textWithoutDividedWords(
  pages: readonly (readonly Line[])[],
): Generator<string, void> {
  let divided = false;
  for (const lines of pages)
    yield lines
      .map((line) => {
        const start = beforeHyphen(line);
        const text = start?.replace(LAST_LETTERS, "") ?? line.text;
        const own = divided ? text.replace(FIRST_LETTERS, "") : text;
        divided = start !== null;
        return own;
      })
      .join("\n");
}

interface Spelling {
  readonly words: ReadonlyMap<string, number>;
  readonly compounds: ReadonlyMap<string, number>;
  readonly firstParts: ReadonlySet<string>;
  readonly lastParts: ReadonlySet<string>;
}

const OTHER_HYPHENS = /[\u{2010}\u{2011}]/gu;
const WRITTEN_WORD = /[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu;

function* spellingOf(
  pages: readonly (readonly Line[])[],
): Generator<void, Spelling> {
  const words = new Map<string, number>();
  const compounds = new Map<string, number>();
  const firstParts = new Set<string>();
  const lastParts = new Set<string>();
  const count = (counts: Map<string, number>, key: string) =>
    counts.set(key, (counts.get(key) ?? 0) + 1);
  yield* mapInSteps([...textWithoutDividedWords(pages)], (page) => {
    const text = page.toLowerCase().replaceAll(OTHER_HYPHENS, "-");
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
  });
  return { words, compounds, firstParts, lastParts };
}

const LOWER_CASE_START = /^\p{Ll}/u;

/** "inter-group" alone does not make "inter-action" a compound: "action" must also be a word of the paper. */
const hasPartsOfCompounds = (
  { words, firstParts, lastParts }: Spelling,
  first: string,
  last: string,
): boolean => lastParts.has(last) || (firstParts.has(first) && words.has(last));

function isCompound(spelling: Spelling, start: string, rest: string): boolean {
  const first = LAST_LETTERS.exec(start)?.[0].toLowerCase();
  const last = FIRST_LETTERS.exec(rest)?.[0].toLowerCase();
  // One side has no letter, as in "COVID-19" or "12-month".
  if (first === undefined || last === undefined) return true;
  const compound = spelling.compounds.get(`${first}-${last}`) ?? 0;
  const whole = spelling.words.get(first + last) ?? 0;
  if (compound !== whole) return compound > whole;
  // The counts are equal. A capital keeps the hyphen ("Smith-Jones"); else the other compounds of the paper decide.
  return (
    !LOWER_CASE_START.test(rest) || hasPartsOfCompounds(spelling, first, last)
  );
}

export function* pageLines(
  pages: readonly PageFacts[],
): Generator<void, PageLines[]> {
  const linesOfPages = pages.map(linesOf);
  const furnitureOfPages = yield* furnitureOf(pages);
  const bodies = linesOfPages.map((lines, at) =>
    bodyLines(lines, furnitureOfPages[at]!),
  );
  const spelling = yield* spellingOf(bodies);
  return yield* mapInSteps(bodies, (lines, page) => ({
    furniture: furnitureOfPages[page]!,
    hyphens: lines.flatMap((line, at) => {
      const start = beforeHyphen(line);
      const rest = (lines[at + 1] ?? bodies[page + 1]?.[0])?.text;
      return start !== null &&
        rest !== undefined &&
        isCompound(spelling, start, rest)
        ? [line.place]
        : [];
    }),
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

const joinLines = (
  lines: readonly Line[],
  hyphens: readonly number[],
  lineEnd: (line: Line, next: Line | undefined) => string,
): string =>
  lines
    .map((line, at) => joinedLine(line, lines[at + 1], { hyphens, lineEnd }))
    .join("");

/** The letters of Chinese and Japanese, which have no space between words. */
const LETTER = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}ー";
/** The marks that have white space after them in the character. "〉" and "·" are not here, because a formula uses them too. The record has "，" as ",". */
const WIDE_MARK = "[、。」』】》]";
const UNSPACED_LINE_END = regex(
  `[${LETTER}]\n[${LETTER}\\p{P}]|\\p{P}\n[${LETTER}]|${WIDE_MARK}\n(?!\\p{sc=Hangul})`,
  "u",
);

const spaceBetween = (
  { text, endsParagraph }: Line,
  next: Line | undefined,
): string =>
  !endsParagraph &&
  next !== undefined &&
  UNSPACED_LINE_END.test(`${text}\n${next.text}`)
    ? ""
    : " ";

export const PAGE_BREAK = "\n";
export const PAGE_BREAK_IN_WORD = "\u{ad}";

/** Ends with a page break when its last word is whole. */
export const pageBody = (
  page: PageFacts,
  { furniture, hyphens }: PageLines,
): string =>
  joinLines(bodyLines(linesOf(page), furniture), hyphens, spaceBetween).replace(
    / $/u,
    PAGE_BREAK,
  );

export interface BodyLine {
  readonly facts: LineFacts;
  /** In the body of the page: `slice(start, start + facts.text.length)`, with no hyphen that joins the line to the next one. */
  readonly start: number;
}

/** The lines of `pageBody`, in its order. */
export function linesOfBody(
  page: PageFacts,
  { furniture, hyphens }: PageLines,
): BodyLine[] {
  const lines = bodyLines(linesOf(page), furniture);
  let end = 0;
  return lines.map((line, at) => {
    const start = end;
    end += joinedLine(line, lines[at + 1], {
      hyphens,
      lineEnd: spaceBetween,
    }).length;
    return { facts: line, start };
  });
}

/** A word that the page end divides keeps its hyphen, because its rest is on the next page. */
export function pageBodyWithBreaks(
  page: PageFacts,
  { furniture, hyphens }: PageLines,
): string {
  const lines = bodyLines(linesOf(page), furniture);
  return joinLines(
    lines,
    [...hyphens, ...lines.slice(-1).map(({ place }) => place)],
    ({ endsParagraph }) => (endsParagraph ? "\n\n" : "\n"),
  ).trim();
}

/** The Search Tokenizer makes a token of each character of these scripts. */
const UNSPACED =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
const WORD_REST = regex.as(`^[^\\s${UNSPACED}]*`, "u");
const WORD = regex.as(`[${UNSPACED}]|[^\\s${UNSPACED}]+`, "gu");
const HAS_TOKEN = /[\p{L}\p{N}]/u;

const wordsOf = (text: string) =>
  text.matchAll(WORD).filter(([word]) => HAS_TOKEN.test(word));

function startOf(text: string): string {
  const last = wordsOf(text)
    .drop(SEAM_WORDS - 1)
    .next().value;
  return last === undefined ? text : text.slice(0, last.index + last[0].length);
}

const endOf = (text: string): string =>
  text.slice(wordsOf(text).toArray().at(-SEAM_WORDS)?.index ?? 0);

export const withNextPage = (body: string, next: string): PageText => ({
  text: body === "" ? "" : `${body}${startOf(next)}`.trimEnd(),
  nextStart: body.length,
});

/** Has the offsets of a `Citation`: one page break comes between the two bodies. */
export const withWholeNextPage = (body: string, next: string): string =>
  body.endsWith(PAGE_BREAK) || next === ""
    ? body + next
    : body + PAGE_BREAK_IN_WORD + next;

/** The seam is the text around the page end, for a phrase over it. It has its own column, so that the search can drop a page that has only words of the next page. */
export interface IndexedPage {
  readonly text: string;
  readonly seam: string;
}

export const indexedPage = (body: string, next: string): IndexedPage => ({
  // A word that the page end divides is a word of the page where it starts.
  text: body.endsWith(PAGE_BREAK) ? body : body + WORD_REST.exec(next)![0],
  seam: next === "" ? "" : endOf(body) + startOf(next),
});

export function withPageBreak(
  { text, nextStart }: PageText,
  ranges: readonly UnitRange[],
): { readonly text: string; readonly ranges: readonly UnitRange[] } {
  if (nextStart >= text.length || text[nextStart - 1] === PAGE_BREAK)
    return { text, ranges };
  return {
    text: text.slice(0, nextStart) + PAGE_BREAK_IN_WORD + text.slice(nextStart),
    ranges: ranges.map(([start, end]) => [
      start < nextStart ? start : start + 1,
      end <= nextStart ? end : end + 1,
    ]),
  };
}
