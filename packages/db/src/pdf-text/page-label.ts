import type { PageStructureRecord } from "#pdf-record/index.ts";

import { regex } from "@zotlit/config/regex";

import type { EdgeLine } from "./page-edges.ts";
import { asSeen, edgeLines, endsOf } from "./page-edges.ts";
import type { PageSource, PrintedPage } from "./page-source.ts";
import { STEP_PAGES } from "./page-source.ts";

const FIRST_NUMBER = regex(
  "^[-–—\\s]*(?<prefix>[A-Za-z]?)(?<number>\\d{1,5})(?![\\d.,:]*\\d)",
  "u",
);
const LAST_NUMBER = regex(
  "(?:^|[^\\d.])(?<prefix>[A-Za-z]?)(?<number>\\d{1,5})[-–—\\s]*$",
  "u",
);
/** "Page 2 of 7" and "2/7". A date such as "10/28" matches too, but it does not go up with the pages. */
const NUMBER_OF_TOTAL = regex(
  "(?:^|[^\\d./])(?<prefix>[A-Za-z]?)(?<number>\\d{1,5})\\s*(?:of|/)\\s*\\d{1,5}[-–—\\s]*$",
  "u",
);

const PAGE_MARK = "p";

const prefixOf = (letter: string): string =>
  letter === PAGE_MARK ? "" : letter.toUpperCase();

/** With a fourth line, 418 labels of 45,387 pages change, some for the worse. */
const LABEL_EDGE_LINES = 3;

const prefixByCandidateNumber = (
  ends: readonly EdgeLine[],
): ReadonlyMap<number, string> =>
  new Map(
    ends.flatMap(({ text }) =>
      [FIRST_NUMBER, LAST_NUMBER, NUMBER_OF_TOTAL].flatMap(
        (pattern): [number, string][] => {
          const found = pattern.exec(text)?.groups;
          return found ? [[Number(found.number), prefixOf(found.prefix)]] : [];
        },
      ),
    ),
  );

const MIN_SERIES_SHARE = 0.4;

/** A title page often prints no number: a series that starts or ends this near to the edge of the file goes on to the edge. */
const SERIES_GAP = 2;

const mostFrequent = (texts: readonly string[]): string =>
  [...Map.groupBy(texts, (text) => text)].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )[0]![0];

export interface PrintedLabel {
  readonly prefix: string;
  readonly number: number;
}

interface PageNumber {
  readonly page: number;
  readonly shift: number;
}

const isDense = (found: readonly PageNumber[]): boolean =>
  found.length / (found.at(-1)!.page - found[0]!.page + 1) >= MIN_SERIES_SHARE;

/** The number of a contents entry can fit a series by accident. */
function denseSpan(
  found: readonly PageNumber[],
  enough: number,
): readonly PageNumber[] {
  const starts = Array.from(found.keys())
    .slice(0, 1 - enough)
    .filter((at) => isDense(found.slice(at, at + enough)));
  return starts.length === 0
    ? []
    : found.slice(starts[0], starts.at(-1)! + enough);
}

/** The numbers at the page edges that go up by one with each page. */
function seriesLabels(
  numbers: readonly ReadonlyMap<number, string>[],
): (PrintedLabel | null)[] {
  const pagesOf = Map.groupBy(
    numbers.flatMap((found, page) =>
      Array.from(found.keys(), (number) => ({ page, shift: number - page })),
    ),
    ({ shift }) => shift,
  );
  const enough = Math.max(2, Math.min(4, Math.ceil(numbers.length * 0.3)));
  const labels = numbers.map((): PrintedLabel | null => null);
  for (const [shift, numbersOfShift] of [...pagesOf].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )) {
    const found = denseSpan(numbersOfShift, enough);
    if (found.length === 0 || !isDense(found)) continue;
    const first = found[0]!.page;
    const last = found.at(-1)!.page;
    const prefix = mostFrequent(
      found.map(({ page }) => numbers[page]!.get(page + shift)!),
    );
    const from = first <= SERIES_GAP ? 0 : first;
    const to =
      numbers.length - 1 - last <= SERIES_GAP ? numbers.length - 1 : last;
    for (let page = from; page <= to; page++)
      if (labels[page] === null && page + shift > 0)
        labels[page] = { prefix, number: page + shift };
  }
  return labels;
}

const UNDOTTED_PAGE_NUMBER = regex(
  "^p(?<first>\\d{1,4})(?!\\S)|(?<!\\S)p(?<last>\\d{1,4})$",
  "u",
);

function markedNumber(ends: readonly EdgeLine[]): number | null {
  for (const { text } of ends) {
    const found = UNDOTTED_PAGE_NUMBER.exec(text)?.groups;
    if (found) return Number(found.first ?? found.last);
  }
  return null;
}

/** The numbers such as "p301" of a file with two paper pages on some of its pages. A protein such as p53 is on few page edges, or is the same on each. */
function markedNumbers(numbers: readonly (number | null)[]): (number | null)[] {
  const marked = numbers.filter((number) => number !== null);
  const goesUp = new Set(
    marked.filter(
      (number, at) =>
        number > (marked[at - 1] ?? Infinity) ||
        number < (marked[at + 1] ?? -Infinity),
    ),
  );
  return numbers.map((number) =>
    number !== null &&
    goesUp.has(number) &&
    marked.length / numbers.length >= MIN_SERIES_SHARE
      ? number
      : null,
  );
}

export function* printedLabels(
  pages: PageSource<PrintedPage>,
): Generator<void, (PrintedLabel | null)[]> {
  const candidates: ReadonlyMap<number, string>[] = [];
  const marked: (number | null)[] = [];
  for (let at = 0; ; at++) {
    if (at % STEP_PAGES === 0) yield;
    const page = pages.at(at);
    if (page === undefined) break;
    const ends = endsOf(edgeLines(asSeen(page)), LABEL_EDGE_LINES);
    candidates.push(prefixByCandidateNumber(ends));
    marked.push(markedNumber(ends));
  }
  const goingUp = markedNumbers(marked);
  return seriesLabels(candidates).map((label, page) => {
    const number = goingUp[page]!;
    return number === null ? label : { prefix: "", number };
  });
}

/** "-" is Zotero's label for a page before its page 1, and "" is an empty label of the file. */
const NO_LABEL = /^[\s-]*$/u;

export interface PageLabel {
  readonly printed: string | null;
  readonly fallback: string | null;
}

const labelOrNull = (label: string | undefined): string | null =>
  label === undefined || NO_LABEL.test(label) ? null : label;

export const pageLabels = (
  printed: readonly (PrintedLabel | null)[],
  {
    detectedLabels,
    pageLabels: catalog,
  }: Pick<PageStructureRecord, "detectedLabels" | "pageLabels">,
): PageLabel[] =>
  printed.map((label, page) => ({
    printed: label && `${label.prefix}${label.number}`,
    fallback: labelOrNull((detectedLabels ?? catalog)?.[page]),
  }));

const PAGE_RANGE = regex(
  "^\\s*(?<prefix>[A-Za-z]?)(?<first>\\d+)\\s*[-–—]+\\s*[A-Za-z]?(?<last>\\d+)\\s*$",
  "u",
);

/** Null unless the range has the page count of the file, or one fewer. */
export function labelFromField(
  field: string,
  { pageIndex, pageCount }: { pageIndex: number; pageCount: number },
): string | null {
  const range = PAGE_RANGE.exec(field)?.groups;
  if (!range) return null;
  const { prefix, first, last } = range;
  const start = Number(first);
  // "1345-59" ends at 1359.
  const end = Number(first.slice(0, -last.length) + last);
  const pages = end - start + 1;
  return pages > 0 && (pageCount === pages || pageCount === pages + 1)
    ? `${prefix.toUpperCase()}${start + pageIndex}`
    : null;
}
