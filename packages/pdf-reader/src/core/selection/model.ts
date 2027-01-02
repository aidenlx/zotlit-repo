import type { Held } from "#/core/document/lifetime.ts";
import type { TextSpan } from "#/core/selection/span.ts";
import type { SelectedText } from "#/core/types.ts";

import type { PageRange, StructuredChar } from "@zotlit/pdf-structure";
import {
  isWordBreakingHyphen,
  joinPages,
  textRange,
} from "@zotlit/pdf-structure";

import { sentenceUnder } from "#/core/selection/sentence.ts";
import { contains, orderedEnds, rangeOnPage } from "#/core/selection/span.ts";

export interface PlacedWords {
  readonly selected: SelectedText;
  readonly span: TextSpan;
}

export interface UnplacedWords {
  readonly selected: SelectedText;
  readonly span: null;
}

export type Chosen = PlacedWords | UnplacedWords;

export type ChosenState = Chosen | "adjusting" | null;

export interface SelectionFeeder extends Disposable {
  choose(span: TextSpan): void;
  choosePage(pageIndex: number): void;
  clear(): boolean;
}

export type CharsOf = (pageIndex: number) => readonly StructuredChar[] | null;

export const isChosen = (state: ChosenState): state is Chosen =>
  typeof state === "object" && state !== null;

export function rangesOf(span: TextSpan, charsOf: CharsOf): PageRange[] {
  const [first, last] = orderedEnds(span);
  const ranges: PageRange[] = [];
  for (
    let pageIndex = first.pageIndex;
    pageIndex <= last.pageIndex;
    pageIndex++
  ) {
    const chars = charsOf(pageIndex);
    if (chars)
      ranges.push({
        pageIndex,
        chars,
        ...rangeOnPage(span, pageIndex, chars.length),
      });
  }
  return ranges;
}

export function placedWords(span: TextSpan, charsOf: CharsOf): PlacedWords {
  const ranges = rangesOf(span, charsOf);
  const pages = ranges
    .map(({ pageIndex, chars, from, to }) => {
      const last = chars[to - 1];
      return {
        pageIndex,
        ...textRange(chars, from, to),
        ...(last?.ignorable === true &&
          isWordBreakingHyphen(last.c) && { continuesWord: true }),
      };
    })
    .filter(({ rects }) => rects.length > 0);
  return {
    selected: { text: joinPages(pages), pages },
    span,
  };
}

export const unplacedWords = (text: string): UnplacedWords => ({
  selected: { text, pages: [] },
  span: null,
});

export const pageAndNeighbors = (pageIndex: number, { headless }: Held) =>
  [pageIndex - 1, pageIndex, pageIndex + 1].filter(
    (at) => at >= 0 && at < headless.proxy.numPages,
  );

export function sentenceOfPart(
  span: TextSpan,
  charsOf: CharsOf,
): TextSpan | null {
  const start = rangesOf(span, charsOf).find(({ from, to }) => from < to);
  const picked = start && sentenceUnder(start.pageIndex, start.from, charsOf);
  return picked?.by === "sentence" &&
    contains(picked.span, span) &&
    !contains(span, picked.span)
    ? picked.span
    : null;
}
