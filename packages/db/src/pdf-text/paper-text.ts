import type { LineFacts, PageFacts } from "#pdf-record/index.ts";

import type { LeftOutLine } from "@zotlit/shared/anchor-quote";
import { leftOutIn } from "@zotlit/shared/anchor-quote";

import type { PageLines } from "./page-text.ts";
import {
  leftOutOfBody,
  linesOfBody,
  PAGE_BREAK,
  PAGE_BREAK_IN_WORD,
  pageBody,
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
  readonly text: string;
  readonly pageStarts: readonly number[];
  readonly lines: readonly PaperLine[];
  readonly leftOut: readonly LeftOutLine[];
}

export function paperText(
  pages: readonly { readonly page: PageFacts; readonly lines: PageLines }[],
): PaperText {
  const pageStarts: number[] = [];
  const texts: string[] = [];
  let length = 0;
  for (const { page, lines } of pages) {
    const body = pageBody(page, lines);
    const text = body.endsWith(PAGE_BREAK) ? body : body + PAGE_BREAK_IN_WORD;
    pageStarts.push(length);
    texts.push(text);
    length += text.length;
  }
  return {
    text: texts.join(""),
    pageStarts,
    lines: pages.flatMap(({ page, lines }, pageIndex) =>
      linesOfBody(page, lines).map(({ facts, start }) => ({
        pageIndex,
        start: pageStarts[pageIndex]! + start,
        end: pageStarts[pageIndex]! + start + facts.text.length,
        facts,
      })),
    ),
    leftOut: pages.flatMap(({ page, lines }, pageIndex) =>
      leftOutOfBody(page, lines).map((line) => ({
        ...line,
        insertAt: pageStarts[pageIndex]! + line.insertAt,
      })),
    ),
  };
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

export const leftOutOfPageText = (
  { text, pageStarts, leftOut }: PaperText,
  pageIndex: number,
): LeftOutLine[] =>
  leftOutIn(leftOut, [
    pageStarts[pageIndex]!,
    (pageStarts[pageIndex + 1] ?? text.length) - 1,
  ]);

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
