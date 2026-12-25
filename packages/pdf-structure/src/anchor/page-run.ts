import type { Rect, StructuredChar } from "#chars.ts";

import type { MatchKey } from "@zotlit/shared/text-norm";
import { foldVariants, matchKey } from "@zotlit/shared/text-norm";

import { WORD_BREAKING_HYPHEN } from "#text-selection.ts";

export type AnchorChar = Pick<
  StructuredChar,
  "c" | "rect" | "spaceAfter" | "lineBreakAfter" | "ignorable"
>;

export interface AnchorPage {
  /** From `readableChars`. */
  readonly chars: readonly AnchorChar[];
  /** The line boxes of running heads, running feet, page numbers and stamps. Leave it out when they are not known. */
  readonly furniture?: readonly Rect[];
}

/** Offsets in the `readableChars` of the page. */
export interface PdfRun {
  readonly pageIndex: number;
  readonly start: number;
  readonly end: number;
}

/** One text in reading order. A page has two runs or more when furniture is in the middle of the text. */
export type PdfSpan = readonly [PdfRun, ...PdfRun[]];

/** Characters of one page with no line left out between them. */
interface Segment {
  readonly pageIndex: number;
  readonly sourceStart: number;
}

/** The text of pages that follow one another, as one key. */
export interface PageRun {
  readonly source: string;
  readonly key: MatchKey;
  /** `foldVariants` of `key.text`. */
  readonly folded: string;
  readonly segments: readonly Segment[];
  /** The character of each unit of `source`, as an offset in its page. */
  readonly offsets: Uint32Array;
  /** The units of the key that start a line. */
  readonly lineStarts: readonly number[];
}

/** In points. The boxes of a page record are rounded to a tenth. */
const BOX_ROUNDING = 0.1;

function isFurniture(
  line: readonly AnchorChar[],
  furniture: readonly Rect[],
): boolean {
  if (furniture.length === 0) return false;
  const box = [
    Math.min(...line.map(({ rect }) => rect[0])),
    Math.min(...line.map(({ rect }) => rect[1])),
    Math.max(...line.map(({ rect }) => rect[2])),
    Math.max(...line.map(({ rect }) => rect[3])),
  ];
  return furniture.some((other) =>
    other.every((side, at) => Math.abs(side - box[at]!) <= BOX_ROUNDING),
  );
}

const lineEndsOf = (chars: readonly AnchorChar[]): number[] =>
  chars.flatMap(({ lineBreakAfter }, at) =>
    lineBreakAfter || at === chars.length - 1 ? [at + 1] : [],
  );

export function pageRun(
  pages: readonly (AnchorPage & { readonly pageIndex: number })[],
  { withFurniture }: { readonly withFurniture: boolean },
): PageRun {
  const parts: string[] = [];
  const offsets: number[] = [];
  const segments: Segment[] = [];
  const lines: number[] = [];
  const put = (text: string, offset: number) => {
    parts.push(text);
    for (let unit = 0; unit < text.length; unit++) offsets.push(offset);
  };
  for (const { pageIndex, chars, furniture = [] } of pages) {
    let start = 0;
    let startsSegment = true;
    for (const end of lineEndsOf(chars)) {
      const isLeftOut =
        !withFurniture && isFurniture(chars.slice(start, end), furniture);
      if (!isLeftOut) {
        if (startsSegment)
          segments.push({ pageIndex, sourceStart: offsets.length });
        lines.push(offsets.length);
        for (let at = start; at < end; at++) {
          const { c, spaceAfter, ignorable } = chars[at]!;
          const isLineEnd = at === end - 1;
          if (!ignorable || (c === WORD_BREAKING_HYPHEN && isLineEnd))
            put(c.replaceAll("\n", " "), at);
          if (isLineEnd) put("\n", at);
          else if (spaceAfter) put(" ", at);
        }
      }
      startsSegment = isLeftOut;
      start = end;
    }
  }
  const source = parts.join("");
  const key = matchKey(source);
  return {
    source,
    key,
    folded: foldVariants(key.text),
    segments,
    offsets: Uint32Array.from(offsets),
    lineStarts: lines.map((at) => unitFrom(key, at)),
  };
}

/** The first unit of the key at or after a place in the source. */
export function unitFrom({ sourceStart }: MatchKey, source: number): number {
  let low = 0;
  let high = sourceStart.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sourceStart[middle]! < source) low = middle + 1;
    else high = middle;
  }
  return low;
}

const segmentAt = ({ segments }: PageRun, source: number): number =>
  Math.max(
    segments.findLastIndex(({ sourceStart }) => sourceStart <= source),
    0,
  );

/** Each part is a range of `source`. */
export function spanOf(
  run: PageRun,
  parts: readonly (readonly [start: number, end: number])[],
): PdfSpan {
  const runs = parts.flatMap(([start, end]) => {
    const first = segmentAt(run, start);
    const last = segmentAt(run, end - 1);
    return run.segments
      .slice(first, last + 1)
      .map(({ pageIndex, sourceStart }, at): PdfRun => ({
        pageIndex,
        start: run.offsets[Math.max(sourceStart, start)]!,
        end:
          run.offsets[
            Math.min(run.segments[first + at + 1]?.sourceStart ?? end, end) - 1
          ]! + 1,
      }));
  });
  return runs as [PdfRun, ...PdfRun[]];
}

/** `at` is the place among the units of the page, from 0 to 1. */
export function placeOf(
  run: PageRun,
  unit: number,
): { readonly pageIndex: number; readonly at: number } {
  const { key, segments } = run;
  const { pageIndex } = segments[segmentAt(run, key.sourceStart[unit]!)]!;
  const first = segments.find((segment) => segment.pageIndex === pageIndex)!;
  const next = segments.find((segment) => segment.pageIndex > pageIndex);
  const start = unitFrom(key, first.sourceStart);
  const end = next ? unitFrom(key, next.sourceStart) : key.text.length;
  return { pageIndex, at: (unit - start) / (end - start) };
}
