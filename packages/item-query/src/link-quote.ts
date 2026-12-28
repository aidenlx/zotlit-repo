import { regex } from "@zotlit/config/regex";
import { CHINESE_JAPANESE } from "@zotlit/shared/text-norm";

import type { MatchRange } from "./search.ts";

/** A word alone is in many places of a file. */
const ENOUGH_WIDTH = 32;

const WORD = regex.as(
  `[${CHINESE_JAPANESE}]\\p{M}*|[^\\s${CHINESE_JAPANESE}]+`,
  "gu",
);
/** Each has 9 characters in a link, and tells more than a letter of an alphabet. */
const WIDE_LETTER = regex.as(`[${CHINESE_JAPANESE}\\p{sc=Hangul}]`, "gu");

const isEnough = (text: string): boolean =>
  text.length + (text.match(WIDE_LETTER)?.length ?? 0) >= ENOUGH_WIDTH;

/** Where the words of a part of `text` start before the range, and where they end after it. */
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

/** A short range with the words around it, one before it and one after it in turn. */
export function quoteWithin(
  text: string,
  range: MatchRange,
  sentences: MatchRange,
): MatchRange {
  const { starts, ends } = wordEdges(text, sentences, range);
  let [start, end] = range;
  const isShort = () => !isEnough(text.slice(start, end));
  while (isShort() && starts.length + ends.length > 0) {
    start = starts.pop() ?? start;
    if (isShort()) end = ends.shift() ?? end;
  }
  return [start, end];
}

/** Each side of the page end has enough words, also of another sentence. When a newer file no longer has the text of one side, a short side is easy to find at another line. */
export function quoteOverPageEnd(
  text: string,
  range: MatchRange,
  pageEnd: number,
): MatchRange {
  const edges = wordEdges(text, [0, text.length], range);
  const starts = [...edges.starts, range[0]];
  const ends = [range[1], ...edges.ends];
  return [
    starts.findLast((start) => isEnough(text.slice(start, pageEnd))) ??
      starts[0]!,
    ends.find((end) => isEnough(text.slice(pageEnd, end))) ?? ends.at(-1)!,
  ];
}
