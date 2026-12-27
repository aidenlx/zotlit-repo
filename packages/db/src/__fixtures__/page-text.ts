import type { PageFacts } from "#pdf-record/index.ts";
import type { PageLines } from "#pdf-text/page-text.ts";

import { printedLabels } from "#pdf-text/page-label.ts";
import { pageLines } from "#pdf-text/page-text.ts";

export { withoutClipped } from "#pdf-text/page-source.ts";
export { bodyWithLines } from "#pdf-text/page-text.ts";
export type { PageLines } from "#pdf-text/page-text.ts";
export { pageView } from "#pdf-text/page-view.ts";

function resultOf<Result>(steps: Generator<void, Result>): Result {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export const linesOfPages = (pages: readonly PageFacts[]): PageLines[] =>
  resultOf(pageLines(pages, resultOf(printedLabels(pages))));
