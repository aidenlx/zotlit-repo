import type { StructuredChar } from "#chars.ts";
import type { PdfRectsPosition } from "#sort-index.ts";

import type { PdfSpan } from "./page-run.ts";

import { textRange } from "#text-selection.ts";

/** The rectangles that Zotero stores for a highlight, one for each line. `charsOf` gives the `readableChars` of a page. */
export function positionOfSpan(
  span: PdfSpan,
  charsOf: (pageIndex: number) => readonly StructuredChar[],
): PdfRectsPosition {
  const { pageIndex } = span[0];
  const rectsOn = (page: number) =>
    span
      .filter((run) => run.pageIndex === page)
      .flatMap(({ start, end }) => textRange(charsOf(page), start, end).rects);
  const nextPageRects = rectsOn(pageIndex + 1);
  return {
    pageIndex,
    rects: rectsOn(pageIndex),
    ...(nextPageRects.length > 0 && { nextPageRects }),
  };
}
