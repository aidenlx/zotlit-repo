import type { PageRange } from "#text-selection.ts";

import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt } from "@zotlit/shared/anchor-quote";

import type { PageText } from "./page-run.ts";
import { pageText } from "./page-run.ts";

const onOneLine = (text: string): string => text.replaceAll(/\s+/gu, " ");

const unitsOf = (
  { source, offsets }: PageText,
  { from, to }: PageRange,
): readonly [start: number, end: number] => {
  const start = offsets.findIndex((offset) => offset >= from);
  const end = offsets.findLastIndex((offset) => offset < to) + 1;
  return [start === -1 ? source.length : start, end];
};

export function anchorOfRanges(
  ranges: readonly PageRange[],
): DurableAnchor<PdfLocator> | null {
  const [first, second] = ranges.filter(({ from, to }) => from < to);
  if (!first) return null;
  const { pageIndex } = first;
  const next = second?.pageIndex === pageIndex + 1 ? second : undefined;
  const own = pageText(first.chars, []);
  const following = next && pageText(next.chars, []);
  const pageEnd = own.source.length;
  const [start, ownEnd] = unitsOf(own, first);
  const end =
    next && following ? pageEnd + unitsOf(following, next)[1] : ownEnd;
  const text = own.source + (following?.source ?? "");
  const exact = text.slice(start, end);
  if (exact.trim() === "") return null;
  const { quote, at } = quoteAt(
    text,
    [
      start + exact.length - exact.trimStart().length,
      end - exact.length + exact.trimEnd().length,
    ],
    { pageEnd },
  );
  return {
    exact: onOneLine(quote.exact),
    prefix: onOneLine(quote.prefix),
    suffix: onOneLine(quote.suffix),
    hint: {
      kind: "pdf",
      pageIndex,
      ...(next && { endPageIndex: next.pageIndex }),
      at,
    },
  };
}
