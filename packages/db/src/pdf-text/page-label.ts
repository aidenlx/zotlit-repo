import type { PageFacts, PageStructureRecord } from "#pdf-record/index.ts";

import { regex } from "@zotlit/config/regex";

import { edgeTexts } from "./page-text.ts";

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

const prefixByCandidateNumber = (
  page: PageFacts,
): ReadonlyMap<number, string> =>
  new Map(
    edgeTexts(page).flatMap((text) =>
      [FIRST_NUMBER, LAST_NUMBER, NUMBER_OF_TOTAL].flatMap(
        (pattern): [number, string][] => {
          const found = pattern.exec(text.normalize("NFKC").trim())?.groups;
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

/** The numbers at the page edges that go up by one with each page. */
function printedLabels(pages: readonly PageFacts[]): (string | null)[] {
  const numbers = pages.map(prefixByCandidateNumber);
  const pagesOf = Map.groupBy(
    numbers.flatMap((found, page) =>
      Array.from(found.keys(), (number) => ({ page, shift: number - page })),
    ),
    ({ shift }) => shift,
  );
  const enough = Math.max(2, Math.min(4, Math.ceil(pages.length * 0.3)));
  const labels = pages.map((): string | null => null);
  for (const [shift, found] of [...pagesOf].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )) {
    const first = found[0]!.page;
    const last = found.at(-1)!.page;
    if (
      found.length < enough ||
      found.length / (last - first + 1) < MIN_SERIES_SHARE
    )
      continue;
    const prefix = mostFrequent(
      found.map(({ page }) => numbers[page]!.get(page + shift)!),
    );
    const from = first <= SERIES_GAP ? 0 : first;
    const to = pages.length - 1 - last <= SERIES_GAP ? pages.length - 1 : last;
    for (let page = from; page <= to; page++)
      if (labels[page] === null && page + shift > 0)
        labels[page] = `${prefix}${page + shift}`;
  }
  return labels;
}

const UNDOTTED_PAGE_NUMBER = regex(
  "^p(?<first>\\d{1,4})(?!\\S)|(?<!\\S)p(?<last>\\d{1,4})$",
  "u",
);

function markedNumber(page: PageFacts): number | null {
  for (const text of edgeTexts(page)) {
    const found = UNDOTTED_PAGE_NUMBER.exec(
      text.normalize("NFKC").trim(),
    )?.groups;
    if (found) return Number(found.first ?? found.last);
  }
  return null;
}

/** The numbers such as "p301" of a file with two paper pages on some of its pages. A protein such as p53 is on few page edges, or is the same on each. */
function markedLabels(pages: readonly PageFacts[]): (string | null)[] {
  const numbers = pages.map(markedNumber);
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
    marked.length / pages.length >= MIN_SERIES_SHARE
      ? String(number)
      : null,
  );
}

/** "-" is Zotero's label for a page before its page 1, and "" is an empty label of the file. */
const NO_LABEL = /^[\s-]*$/u;

export interface PageLabel {
  readonly printed: string | null;
  readonly fallback: string | null;
}

const labelOrNull = (label: string | undefined): string | null =>
  label === undefined || NO_LABEL.test(label) ? null : label;

export const pageLabels = ({
  pages,
  detectedLabels,
  pageLabels: catalog,
}: Pick<
  PageStructureRecord,
  "pages" | "detectedLabels" | "pageLabels"
>): PageLabel[] => {
  const marked = markedLabels(pages);
  return printedLabels(pages).map((printed, page) => ({
    printed: marked[page] ?? printed,
    fallback: labelOrNull((detectedLabels ?? catalog)?.[page]),
  }));
};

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
