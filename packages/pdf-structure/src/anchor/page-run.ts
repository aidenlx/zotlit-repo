import type { Rect, StructuredChar } from "#chars.ts";

import type { MatchKey } from "@zotlit/shared/text-norm";
import { foldVariants, matchKey, unitFrom } from "@zotlit/shared/text-norm";

import { isWordBreakingHyphen } from "#text-selection.ts";

export type AnchorChar = Pick<
  StructuredChar,
  | "c"
  | "rect"
  | "fontName"
  | "clipped"
  | "spaceAfter"
  | "lineBreakAfter"
  | "ignorable"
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

export interface PageText {
  readonly source: string;
  /** The character of each unit of `source`, as an offset in the page. */
  readonly offsets: Uint32Array;
  /** In units of `source`. */
  readonly segmentStarts: readonly number[];
  /** In units of `source`. */
  readonly lineStarts: readonly number[];
}

export function pageText(
  chars: readonly AnchorChar[],
  furniture: readonly Rect[],
): PageText {
  const parts: string[] = [];
  const offsets: number[] = [];
  const segmentStarts: number[] = [];
  const lineStarts: number[] = [];
  const put = (text: string, offset: number) => {
    parts.push(text);
    for (let unit = 0; unit < text.length; unit++) offsets.push(offset);
  };
  let start = 0;
  let startsSegment = true;
  for (const end of lineEndsOf(chars)) {
    const line = chars.slice(start, end);
    const isLeftOut =
      line.every(({ clipped }) => clipped) || isFurniture(line, furniture);
    if (!isLeftOut) {
      if (startsSegment) segmentStarts.push(offsets.length);
      lineStarts.push(offsets.length);
      for (let at = start; at < end; at++) {
        const { c, spaceAfter, ignorable } = chars[at]!;
        const isLineEnd = at === end - 1;
        if (!ignorable || (isWordBreakingHyphen(c) && isLineEnd))
          put(c.replaceAll("\n", " "), at);
        if (isLineEnd) put("\n", at);
        else if (spaceAfter) put(" ", at);
      }
    }
    startsSegment = isLeftOut;
    start = end;
  }
  return {
    source: parts.join(""),
    offsets: Uint32Array.from(offsets),
    segmentStarts,
    lineStarts,
  };
}

export function pageRun(
  pages: readonly { readonly pageIndex: number; readonly text: PageText }[],
): PageRun {
  const source = pages.map(({ text }) => text.source).join("");
  const key = matchKey(source);
  const offsets = new Uint32Array(source.length);
  const segments: Segment[] = [];
  const lineStarts: number[] = [];
  let first = 0;
  for (const { pageIndex, text } of pages) {
    offsets.set(text.offsets, first);
    for (const start of text.segmentStarts)
      segments.push({ pageIndex, sourceStart: first + start });
    for (const start of text.lineStarts)
      lineStarts.push(unitFrom(key, first + start));
    first += text.source.length;
  }
  return {
    source,
    key,
    folded: foldVariants(key.text),
    segments,
    offsets,
    lineStarts,
  };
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
