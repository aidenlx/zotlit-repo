import type { LineFacts } from "#pdf-record/index.ts";

import type { LeftOutLine } from "@zotlit/shared/anchor-quote";

import type { PageWithLines } from "./page-text.ts";
import {
  bodyWithLines,
  leftOutLines,
  PAGE_BREAK,
  PAGE_BREAK_IN_WORD,
} from "./page-text.ts";

export interface PaperLine {
  readonly pageIndex: number;
  /** In the text of the paper. */
  readonly start: number;
  readonly end: number;
  readonly facts: LineFacts;
}

/** The bodies of all pages as one text, with one page break after each page. */
export interface PaperText {
  readonly pages: readonly PageWithLines[];
  readonly text: string;
  readonly pageStarts: readonly number[];
  readonly lines: readonly PaperLine[];
}

export function paperText(pages: readonly PageWithLines[]): PaperText {
  const pageStarts: number[] = [];
  const texts: string[] = [];
  const paperLines: PaperLine[] = [];
  let length = 0;
  for (const [pageIndex, { page, lines }] of pages.entries()) {
    const { body, lines: placed } = bodyWithLines(page, lines);
    const text = body.endsWith(PAGE_BREAK) ? body : body + PAGE_BREAK_IN_WORD;
    pageStarts.push(length);
    texts.push(text);
    for (const { facts, start } of placed)
      paperLines.push({
        pageIndex,
        start: length + start,
        end: length + start + facts.text.length,
        facts,
      });
    length += text.length;
  }
  return { pages, text: texts.join(""), pageStarts, lines: paperLines };
}

/** Without the break after it. */
export const pageTextOf = (
  { text, pageStarts }: PaperText,
  pageIndex: number,
): string =>
  text.slice(
    pageStarts[pageIndex],
    (pageStarts[pageIndex + 1] ?? text.length) - 1,
  );

export function leftOutOfPageText(
  paper: PaperText,
  pageIndex: number,
): LeftOutLine[] {
  const { page, lines } = paper.pages[pageIndex]!;
  const pageStart = paper.pageStarts[pageIndex]!;
  return leftOutLines(page, lines, {
    body: pageTextOf(paper, pageIndex),
    lineStarts: paper.lines
      .filter((line) => line.pageIndex === pageIndex)
      .map(({ start }) => start - pageStart),
  });
}

/** At offsets in the text of the paper. */
export const leftOutOfPaper = (paper: PaperText): LeftOutLine[] =>
  paper.pageStarts.flatMap((pageStart, pageIndex) =>
    leftOutOfPageText(paper, pageIndex).map((line) => ({
      ...line,
      insertAt: pageStart + line.insertAt,
    })),
  );

export function lineIndexAt({ lines }: PaperText, offset: number): number {
  let first = 0;
  let last = lines.length - 1;
  while (first < last) {
    const middle = (first + last + 1) >> 1;
    if (lines[middle]!.start <= offset) first = middle;
    else last = middle - 1;
  }
  return first;
}
