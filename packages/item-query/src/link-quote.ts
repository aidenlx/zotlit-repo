import { regex } from "@zotlit/config/regex";
import { CHINESE_JAPANESE } from "@zotlit/shared/text-norm";

import type { MatchRange } from "./search.ts";

const MIN_QUOTE_WIDTH = 32;

const WORD = regex.as(
  `[${CHINESE_JAPANESE}]\\p{M}*|[^\\s${CHINESE_JAPANESE}]+`,
  "gu",
);
const WIDE_LETTER = regex.as(`[${CHINESE_JAPANESE}\\p{sc=Hangul}]`, "gu");

const quoteWidth = (text: string): number =>
  text.length + (text.match(WIDE_LETTER)?.length ?? 0);
const isLongEnough = (text: string): boolean =>
  quoteWidth(text) >= MIN_QUOTE_WIDTH;

function wordEdges(
  text: string,
  [from, to]: MatchRange,
  [start, end]: MatchRange,
) {
  const words = Array.from(
    text.slice(from, to).matchAll(WORD),
    ({ 0: word, index }) => ({
      start: from + index,
      end: from + index + word.length,
    }),
  );
  return {
    starts: words.map((word) => word.start).filter((edge) => edge < start),
    ends: words.map((word) => word.end).filter((edge) => edge > end),
  };
}

export function widenWithin(
  text: string,
  range: MatchRange,
  limits: MatchRange,
): MatchRange {
  const { starts, ends } = wordEdges(text, limits, range);
  let [start, end] = range;
  const isShort = () => !isLongEnough(text.slice(start, end));
  while (isShort() && starts.length + ends.length > 0) {
    start = starts.pop() ?? start;
    if (isShort()) end = ends.shift() ?? end;
  }
  return [start, end];
}

/** A newer file can lack the text of one side, and a short other side also stands at the edge of other lines. */
export function widenOverPageEnd(
  text: string,
  range: MatchRange,
  pageEnd: number,
): MatchRange {
  const edges = wordEdges(text, [0, text.length], range);
  const starts = [...edges.starts, range[0]];
  const ends = [range[1], ...edges.ends];
  return [
    starts.findLast((start) => isLongEnough(text.slice(start, pageEnd))) ??
      starts[0]!,
    ends.find((end) => isLongEnough(text.slice(pageEnd, end))) ?? ends.at(-1)!,
  ];
}
