import type { PageFacts } from "#pdf-record/index.ts";
import type { PageLines } from "#pdf-text/page-text.ts";

import { printedLabels } from "#pdf-text/page-label.ts";
import { resultOf } from "#pdf-text/page-source.ts";
import { pageLines } from "#pdf-text/page-text.ts";

export { withoutClipped } from "#pdf-text/page-source.ts";
export { bodyWithLines } from "#pdf-text/page-text.ts";
export type { PageLines } from "#pdf-text/page-text.ts";
export { pageView } from "#pdf-text/page-view.ts";

export const linesOfPages = (pages: readonly PageFacts[]): PageLines[] =>
  resultOf(pageLines(pages, resultOf(printedLabels(pages))));
