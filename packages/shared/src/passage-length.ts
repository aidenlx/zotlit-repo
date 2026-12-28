import { regex } from "@zotlit/config/regex";

import { CHINESE_JAPANESE, UNSPACED } from "./text-norm.ts";

export type TextRange = readonly [start: number, end: number];

const MIN_QUOTE_WIDTH = 32;

const WORD_OF_START = regex.as(`[${UNSPACED}]|[^\\s${UNSPACED}]+`, "gu");

export function startOf(text: string, [start, end]: TextRange): TextRange {
  for (const { 0: word, index } of text
    .slice(start, end)
    .matchAll(WORD_OF_START)) {
    const length = index + word.length;
    if (length >= MIN_QUOTE_WIDTH) return [start, start + length];
  }
  return [start, end];
}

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
  [from, to]: TextRange,
  [start, end]: TextRange,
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
  range: TextRange,
  limits: TextRange,
): TextRange {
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
  range: TextRange,
  pageEnd: number,
): TextRange {
  const edges = wordEdges(text, [0, text.length], range);
  const starts = [...edges.starts, range[0]];
  const ends = [range[1], ...edges.ends];
  return [
    starts.findLast((start) => isLongEnough(text.slice(start, pageEnd))) ??
      starts[0]!,
    ends.find((end) => isLongEnough(text.slice(pageEnd, end))) ?? ends.at(-1)!,
  ];
}
