import type { PageRange } from "#text-selection.ts";

import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { passageAnchor } from "@zotlit/shared/passage";

import type { PageText } from "./page-run.ts";
import { pageText } from "./page-run.ts";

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
  md5: string | null,
): DurableAnchor<PdfLocator> | null {
  const [first, second] = ranges.filter(({ from, to }) => from < to);
  if (!first) return null;
  const { pageIndex } = first;
  const next = second?.pageIndex === pageIndex + 1 ? second : undefined;
  const own = pageText(first.chars, []);
  const following = next && pageText(next.chars, []);
  const { length } = own.source;
  const [start, end] = unitsOf(own, first);
  const anchor = passageAnchor(
    {
      md5,
      pageIndex,
      text: own.source + (following?.source ?? ""),
      pageEnd: length - 1,
    },
    {
      all: [
        start,
        next && following ? length + unitsOf(following, next)[1] : end,
      ],
    },
  );
  return anchor.exact === "" ? null : anchor;
}
