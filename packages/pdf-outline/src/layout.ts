import type { LineFacts, ReadPage } from "@zotlit/db/pdf-record";

import { CAPTION, LEGAL, NEWER_UNICODE, PAGE_NUMBER } from "./patterns.ts";
import { similar } from "./similar.ts";

export type OutlinePage = Pick<ReadPage, "view" | "lines" | "tags" | "links">;

const EDGE_ROWS = 4;
/** The row of a line that is not upright. */
const NO_ROW = 50;
const PAGES_AROUND = 10;

interface Row {
  bottom: number;
  readonly top: number;
  readonly lines: LayoutLine[];
}

/** How many of the pages around have a line at the same place, and with the same text. */
interface Repeats {
  text: number;
  position: number;
  pages: number;
}

export interface LayoutLine extends LineFacts {
  /** The letters of the text in lower case, with `#` for each number. */
  readonly key: string;
  readonly keyLength: number;
  /** In code points, as each count of characters here. */
  readonly chars: number;
  readonly roundedSize: number;
  readonly isPageNumber: boolean;
  readonly isCaption: boolean;
  readonly isLegal: boolean;
  readonly suffix: string;
  readonly startsHigh: boolean;
  readonly edgeNumbers: readonly number[];
  readonly repeats: Repeats;
  /** Bit 1 for the top rows of the page, bit 2 for the bottom rows. */
  sides: number;
  row: number;
  rowSize: number;
}

export interface PageLayout {
  readonly view: OutlinePage["view"];
  readonly lines: readonly LayoutLine[];
  readonly rows: readonly Row[];
  /** The lines of the top and the bottom rows. */
  readonly edges: readonly LayoutLine[];
  /** The rotation of most characters. */
  readonly rotation: number;
}

export interface DocumentLayout {
  readonly pages: readonly PageLayout[];
  readonly bodyFont: number;
  readonly bodySize: number;
  /** For each key, the pages that have it at an edge. */
  readonly edgePages: ReadonlyMap<string, number>;
  readonly repeatedEdges: readonly string[];
  /** Each printed page number minus its page index that enough pages have. */
  readonly numberShifts: ReadonlySet<number>;
}

export function increment<K>(counts: Map<K, number>, key: K, weight = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + weight);
}

function mostFrequent(counts: ReadonlyMap<number, number>): number {
  let best = 0;
  let most = -1;
  for (const [key, count] of counts)
    if (count > most) {
      best = key;
      most = count;
    }
  return best;
}

function roundHalfToEven(x: number): number {
  const floor = Math.floor(x);
  return x - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(x);
}

/** As `round(x, 1)` of Python. */
function tenth(x: number): number {
  return Number.isInteger(x * 4)
    ? roundHalfToEven(x * 10) / 10
    : Number(x.toFixed(1));
}

function digitValue(char: string): number {
  const code = char.codePointAt(0)!;
  if (code < 128) return code - 48;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return (code - zero) % 10;
}

export function numbersIn(text: string): number[] {
  return (text.match(/\p{Nd}{1,5}/gu) ?? []).map((digits) =>
    Array.from(digits).reduce((n, char) => n * 10 + digitValue(char), 0),
  );
}

/** The two letters i that the `i` flag of Python matches and that of JavaScript does not. */
export function plainI(text: string): string {
  return text.replaceAll(/[İı]/gu, "i");
}

function layoutLine(facts: LineFacts): LayoutLine {
  const text = facts.text
    .replaceAll(NEWER_UNICODE, "\uFFFC")
    // oxlint-disable-next-line no-control-regex -- Python counts these characters as white space.
    .replaceAll(/[\x1c-\x1f\x85]/gu, "\t")
    .replaceAll("\uFEFF", "\uFFFC");
  const key = text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .replaceAll(/\p{Nd}+/gu, "#");
  const chars = Array.from(text);
  const folded = plainI(text);
  const first = chars.slice(0, 12).join("");
  const last = chars.slice(-12).join("");
  return {
    ...facts,
    text,
    key,
    keyLength: Array.from(key).length,
    chars: chars.length,
    roundedSize: roundHalfToEven(facts.fontSize * 2) / 2,
    isPageNumber: PAGE_NUMBER.test(folded),
    isCaption: CAPTION.test(folded),
    isLegal: LEGAL.test(folded),
    suffix: chars.slice(-6).join(""),
    startsHigh: (facts.text.codePointAt(0) ?? 0) > 0x2e80,
    edgeNumbers: numbersIn(`${first} ${last}`),
    repeats: { text: 0, position: 0, pages: 0 },
    sides: 0,
    row: NO_ROW,
    rowSize: 1,
  };
}

const doubleMiddle = ({ box }: LayoutLine): number => box[1] + box[3];

function rowsOf(lines: readonly LayoutLine[]): Row[] {
  const rows: Row[] = [];
  const upright = lines
    .filter(({ rotation }) => rotation === 0)
    .toSorted((a, b) => doubleMiddle(b) - doubleMiddle(a));
  for (const line of upright) {
    const row = rows.at(-1);
    if (row && doubleMiddle(line) / 2 > row.bottom) {
      row.bottom = Math.min(row.bottom, line.box[1]);
      row.lines.push(line);
    } else rows.push({ bottom: line.box[1], top: line.box[3], lines: [line] });
  }
  return rows;
}

function pageLayout(page: OutlinePage): PageLayout {
  const lines = page.lines.map(layoutLine);
  const rotations = new Map<number, number>();
  for (const { rotation, chars } of lines)
    increment(rotations, rotation, chars);
  const rows = rowsOf(lines);
  const edges: LayoutLine[] = [];
  for (const [index, row] of rows.entries()) {
    const sides =
      Number(index < EDGE_ROWS) + 2 * Number(rows.length - index <= EDGE_ROWS);
    for (const line of row.lines) {
      line.row = index;
      line.rowSize = row.lines.length;
      line.sides = sides;
      if (sides !== 0) edges.push(line);
    }
  }
  return {
    view: page.view,
    lines,
    rows,
    edges,
    rotation: mostFrequent(rotations),
  };
}

const samePlace = (line: LayoutLine, other: LayoutLine): boolean =>
  (line.sides & other.sides) !== 0 &&
  Math.abs(line.fontSize - other.fontSize) <= 0.7 &&
  (Math.abs(line.box[3] - other.box[3]) <= 4 ||
    Math.abs(line.box[1] - other.box[1]) <= 3);

function countRepeats(pages: readonly PageLayout[], pageIndex: number): void {
  const around = pages
    .slice(Math.max(0, pageIndex - PAGES_AROUND), pageIndex + PAGES_AROUND + 1)
    .filter((page) => page !== pages[pageIndex] && page.lines.length > 0);
  for (const line of pages[pageIndex]!.edges) {
    for (const { edges } of around) {
      const placed = edges.filter((other) => samePlace(line, other));
      line.repeats.pages++;
      if (placed.length > 0) line.repeats.position++;
      if (placed.some((other) => similar(line, other))) line.repeats.text++;
    }
  }
}

/** One step reads one page. */
export function* documentLayout(
  source: readonly OutlinePage[],
): Generator<void, DocumentLayout> {
  const pages: PageLayout[] = [];
  for (const page of source) {
    pages.push(pageLayout(page));
    yield;
  }
  const sizes = new Map<number, number>();
  const fonts = new Map<number, number>();
  const edgePages = new Map<string, number>();
  const edgeLines = new Map<string, number>();
  const shifts = new Map<number, number>();
  for (const [pageIndex, { lines, rows, edges }] of pages.entries()) {
    for (const { fontSize, font, chars } of lines) {
      increment(sizes, tenth(fontSize), chars);
      increment(fonts, font, chars);
    }
    countRepeats(pages, pageIndex);
    for (const { key, keyLength } of edges)
      if (keyLength >= 4) increment(edgeLines, key);
    for (const key of new Set(
      edges.filter(({ keyLength }) => keyLength >= 3).map(({ key }) => key),
    ))
      increment(edgePages, key);
    for (const shift of new Set(
      [...rows.slice(0, 2), ...rows.slice(-2)]
        .flatMap((row) => row.lines)
        .flatMap(({ edgeNumbers }) => edgeNumbers)
        .map((number) => number - pageIndex),
    ))
      increment(shifts, shift);
    yield;
  }
  const bodySize = mostFrequent(sizes);
  const enough = Math.max(2, Math.min(4, 0.3 * pages.length));
  const keysWith = <K>(counts: ReadonlyMap<K, number>, least: number): K[] =>
    [...counts].filter(([, count]) => count >= least).map(([key]) => key);
  return {
    pages,
    bodyFont: mostFrequent(fonts),
    bodySize: bodySize === 0 ? 10 : bodySize,
    edgePages,
    repeatedEdges: keysWith(edgeLines, 2),
    numberShifts: new Set(keysWith(shifts, enough)),
  };
}
