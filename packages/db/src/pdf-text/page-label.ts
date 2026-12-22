import { regex } from "@zotlit/config/regex";

import { edgeTexts } from "./page-text.ts";
import type { PdfTextPage } from "./record.ts";

const FIRST_NUMBER = regex(
  "^[-–—\\s]*(?<prefix>[A-Za-z]?)(?<number>\\d{1,5})(?![\\d.,:]*\\d)",
  "u",
);
const LAST_NUMBER = regex(
  "(?:^|[^\\d.])(?<prefix>[A-Za-z]?)(?<number>\\d{1,5})[-–—\\s]*$",
  "u",
);

/** The numbers that can be the page number of a page, with the letter before each. */
const numbersOf = (page: PdfTextPage): ReadonlyMap<number, string> =>
  new Map(
    edgeTexts(page).flatMap((text) =>
      [FIRST_NUMBER, LAST_NUMBER].flatMap((pattern): [number, string][] => {
        const found = pattern.exec(text.normalize("NFKC").trim())?.groups;
        return found
          ? [[Number(found.number), found.prefix.toUpperCase()]]
          : [];
      }),
    ),
  );

/** A series has its number on this share of its pages or more. */
const SERIES_SHARE = 0.4;

/** A title page often prints no number: a series that starts or ends this near to the edge of the file goes on to the edge. */
const SERIES_GAP = 2;

const mostFrequent = (texts: readonly string[]): string =>
  [...Map.groupBy(texts, (text) => text)].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )[0]![0];

/** The page number that each page prints: the numbers at the page edges that go up by one with each page. Null for a page that is in no series. */
function printedLabels(pages: readonly PdfTextPage[]): (string | null)[] {
  const numbers = pages.map(numbersOf);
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
      found.length / (last - first + 1) < SERIES_SHARE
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

export interface PageLabel {
  /** The number that the page prints. */
  readonly printed: string | null;
  /** The best other label, for a page that prints no number. */
  readonly other: string | null;
}

export function pageLabels(pages: readonly PdfTextPage[]): PageLabel[] {
  const printed = printedLabels(pages);
  return pages.map(({ labels: { catalog, detected } }, page) => ({
    printed: printed[page]!,
    other: detected ?? catalog,
  }));
}

const PAGE_RANGE = regex(
  "^\\s*(?<prefix>[A-Za-z]?)(?<first>\\d+)\\s*[-–—]+\\s*[A-Za-z]?(?<last>\\d+)\\s*$",
  "u",
);

/** The label of a page from the "pages" field of its paper. Null when the range does not have the pages of the file, or one fewer. */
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
