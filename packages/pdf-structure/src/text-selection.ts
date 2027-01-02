// Ported from zotero/reader `src/pdf/selection.js`, `pdf-view.js` and
// `native-text-selection.js` at 132bb787937a540a09513415fd507654eb0e88f9.
// pdf-reader is copyright © 2020–2021 Corporation for Digital Scholarship,
// Vienna, Virginia, USA, and distributed under the GNU Affero General Public
// License v3; ZotLit's AGPL-3.0-or-later grant lets this port be distributed
// under AGPL v3.

import type { Rect, StructuredChar, StructuredPage } from "#chars.ts";
import type { PdfRectsPosition } from "#sort-index.ts";

import { lineJoin } from "@zotlit/shared/text-norm";
import {
  alignTextUnits,
  buildReaderUnitMap,
  getNormalizedUnits,
  selectionTextMatches,
} from "@zotlit/zotero-pdf-structure/port";

import { POSITION_DECIMALS } from "#sort-index.ts";

export interface TextRange {
  readonly rects: Rect[];
  readonly text: string;
}

export interface TextLayerSelection {
  readonly pageIndex: number;
  readonly layerText: string;
  readonly start: number | null;
  readonly end: number | null;
  readonly rects: readonly Rect[];
}

export type PointerMode = "chars" | "words" | "lines";

/**
 * One end of a gesture: a character offset the reader already holds, the
 * point under the pointer, or the centre of the glyph at the edge of the
 * native selection.
 */
export type SelectionEnd =
  | { readonly pageIndex: number; readonly offset: number }
  | PagePoint
  | (PagePoint & { readonly glyph: "start" | "end" });

export interface PointerSelection {
  readonly anchor: SelectionEnd;
  readonly head: SelectionEnd;
  readonly mode: PointerMode;
}

export interface TextSelection {
  readonly text: string;
  readonly pages: readonly TextLayerSelection[];
  /** The gesture's ends, used only when the text layer's text does not match the page's characters. */
  readonly pointer?: PointerSelection;
}

/** A position in a page's text layer, as an offset into its `layerText`. */
export interface LayerPoint {
  readonly pageIndex: number;
  readonly offset: number;
}

export interface VisibleRange {
  readonly start: LayerPoint;
  readonly end: LayerPoint;
}

export interface Placement {
  readonly selected: SelectedText;
  /** `text` when the text layer's text maps onto the characters, `pointer` when the gesture's ends placed it. */
  readonly via: "text" | "pointer";
  /** The selection covered more than the two pages one highlight can hold. */
  readonly trimmed: boolean;
  /** Where the native selection must move to show what is saved, or null when it already does. */
  readonly visible: VisibleRange | null;
}

export interface SelectedText {
  readonly pageIndex: number;
  readonly rects: Rect[];
  readonly nextPageRects?: Rect[];
  readonly text: string;
}

export interface PageText {
  readonly pageIndex: number;
  readonly rects: readonly Rect[];
  readonly text: string;
  readonly continuesWord?: boolean;
}

function rectsFromChars(chars: readonly StructuredChar[]): Rect[] {
  const lineRects: Rect[] = [];
  let current: [number, number, number, number] | null = null;
  for (const { inlineRect, lineBreakAfter } of chars) {
    current ??= [...inlineRect];
    current = [
      Math.min(current[0], inlineRect[0]),
      Math.min(current[1], inlineRect[1]),
      Math.max(current[2], inlineRect[2]),
      Math.max(current[3], inlineRect[3]),
    ];
    if (lineBreakAfter) {
      lineRects.push(current);
      current = null;
    }
  }
  if (current) lineRects.push(current);
  return lineRects;
}

function textFromChars(chars: readonly StructuredChar[]): string {
  const text: string[] = [];
  let lineEnd: StructuredChar | null = null;
  for (const char of chars) {
    if (char.ignorable) continue;
    if (lineEnd) text.push(spaceOver(lineEnd, char));
    text.push(char.c);
    lineEnd = char.lineBreakAfter ? char : null;
    if (!lineEnd && char.spaceAfter) text.push(" ");
  }
  return text.join("").trim();
}

/** Zotero has one space for a line end and two for a paragraph end, in each script. */
function spaceOver(lineEnd: StructuredChar, next: StructuredChar): string {
  const space = lineJoin(lineEnd.c, next.c);
  if (!lineEnd.paragraphBreakAfter) return space;
  // structure.js also ends a paragraph at many wrapped lines of Chinese and Japanese, so only a change of font counts as an end here.
  return space === "" && lineEnd.fontName === next.fontName ? "" : `${space} `;
}

export const joinLines = (texts: readonly string[]): string =>
  texts
    .map((text, at) =>
      at === 0 ? text : lineJoin(texts[at - 1]!, text) + text,
    )
    .join("");

export function textRange(
  chars: readonly StructuredChar[],
  anchorOffset: number,
  headOffset: number,
): TextRange {
  if (anchorOffset === headOffset) return { rects: [], text: "" };
  const rangeChars = chars.slice(
    Math.min(anchorOffset, headOffset),
    Math.max(anchorOffset, headOffset),
  );
  const round = (value: number) =>
    Number.parseFloat(value.toFixed(POSITION_DECIMALS));
  return {
    rects: rectsFromChars(rangeChars).map(
      ([x1, y1, x2, y2]) =>
        [round(x1), round(y1), round(x2), round(y2)] as const,
    ),
    text: textFromChars(rangeChars),
  };
}

const intersects = (a: Rect, b: Rect): boolean =>
  !(b[0] > a[2] || b[2] < a[0] || b[1] > a[3] || b[3] < a[1]);

const centreOf = ([x1, y1, x2, y2]: Rect): Rect => {
  const x = x1 + (x2 - x1) / 2;
  const y = y1 + (y2 - y1) / 2;
  return [x, y, x, y];
};

export function offsetsByRects(
  chars: readonly StructuredChar[],
  rects: readonly Rect[],
): { from: number; to: number } | null {
  const [first] = rects;
  const last = rects.at(-1);
  if (!first || !last || chars.length === 0) return null;
  let from = chars.findIndex((char) => intersects(centreOf(char.rect), first));
  if (from === -1) from = Number.POSITIVE_INFINITY;
  const to =
    chars.findLastIndex((char) => intersects(centreOf(char.rect), last)) + 1;
  return from > to ? null : { from, to };
}

function normalizedPrefix(text: string): { units: string[]; prefix: number[] } {
  const units: string[] = [];
  const prefix = Array.from<number>({ length: text.length + 1 }).fill(0);
  let source = 0;
  for (const character of text) {
    for (let i = 1; i < character.length; i++)
      prefix[source + i] = units.length;
    units.push(...getNormalizedUnits(character));
    source += character.length;
    prefix[source] = units.length;
  }
  return { units, prefix };
}

// structure.js marks every line-final dash ignorable. Only a hyphen breaks a
// word across lines; an em dash or a CJK dash is text the reader sees.
export const isWordBreakingHyphen = (c: string): boolean =>
  c === "-" || c === "\u{2010}";

/**
 * A fake bold draws a glyph again a fraction of a point away; a doubled
 * letter ("ff", "99") sits an advance away, however wide its box is drawn.
 * The share of the glyph's size and the cap in points bound the shift of a
 * fake bold.
 */
const OVERPRINT_SHIFT = 0.12;
const OVERPRINT_SHIFT_CAP = 1;

function overprints(kept: StructuredChar, char: StructuredChar): boolean {
  if (kept.c !== char.c || kept.rotation !== char.rotation) return false;
  const [ax1, ay1, ax2, ay2] = kept.rect;
  const [bx1, by1, bx2, by2] = char.rect;
  const size = Math.min(ax2 - ax1, bx2 - bx1, ay2 - ay1, by2 - by1);
  if (size <= 0) return false;
  const shift = Math.hypot(
    (ax1 + ax2 - bx1 - bx2) / 2,
    (ay1 + ay2 - by1 - by2) / 2,
  );
  return shift <= Math.min(size * OVERPRINT_SHIFT, OVERPRINT_SHIFT_CAP);
}

/**
 * The page's characters as the reader sees them: a line-final dash other
 * than a hyphen stays in the text, and a glyph drawn again over itself
 * (an offset fake bold) is read once. Offsets and boxes stay as they are.
 */
export function readableChars<Char extends StructuredChar>(
  chars: readonly Char[],
): readonly Char[] {
  let kept: StructuredChar | undefined;
  return chars.map((char) => {
    if (char.ignorable)
      return isWordBreakingHyphen(char.c)
        ? char
        : { ...char, ignorable: false };
    if (kept && overprints(kept, char)) return { ...char, ignorable: true };
    kept = char;
    return char;
  });
}

export interface PageRange {
  readonly pageIndex: number;
  readonly chars: readonly StructuredChar[];
  readonly from: number;
  readonly to: number;
}

function mappedRange(
  layer: TextLayerSelection,
  chars: readonly StructuredChar[],
): PageRange | null {
  const dom = normalizedPrefix(layer.layerText);
  const reader = buildReaderUnitMap(chars);
  const toReader = alignTextUnits(dom.units, reader.readerUnits);
  const offset = (at: number, ends: readonly number[]) => {
    const unit = toReader[dom.prefix[at]!];
    return unit === undefined ? undefined : ends[unit];
  };
  const from =
    layer.start === null ? 0 : offset(layer.start, reader.readerStartOffsets);
  const to =
    layer.end === null
      ? chars.length
      : offset(layer.end, reader.readerEndOffsets);
  if (from === undefined || to === undefined) return null;
  return { pageIndex: layer.pageIndex, chars, from, to };
}

function rangesByRects(
  layers: readonly {
    layer: TextLayerSelection;
    chars: readonly StructuredChar[];
  }[],
): PageRange[] | null {
  const covered = layers.flatMap(({ layer, chars }) => {
    const offsets = offsetsByRects(chars, layer.rects);
    return offsets && offsets.from !== offsets.to
      ? [{ index: layer.pageIndex, ...offsets }]
      : [];
  });
  const first = covered[0];
  const last = covered.at(-1);
  if (!first || !last) return null;
  return layers
    .filter(
      ({ layer }) =>
        layer.pageIndex >= first.index && layer.pageIndex <= last.index,
    )
    .map(({ layer, chars }) => ({
      pageIndex: layer.pageIndex,
      chars,
      from: layer.pageIndex === first.index ? first.from : 0,
      to: layer.pageIndex === last.index ? last.to : chars.length,
    }));
}

function closestChar(chars: readonly StructuredChar[], { x, y }: PagePoint) {
  let closest = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, char] of chars.entries()) {
    const d = rectsDist(char.rect, [x, y, x, y]);
    if (d < distance) {
      distance = d;
      closest = index;
    }
  }
  return closest;
}

function closestSpan(
  chars: readonly StructuredChar[],
  { x, y }: PagePoint,
  ends: (char: StructuredChar) => boolean | undefined,
): { from: number; to: number } {
  let best = { from: 0, to: chars.length };
  let distance = Number.POSITIVE_INFINITY;
  let start = 0;
  for (const [index, char] of chars.entries()) {
    if (!ends(char) && index < chars.length - 1) continue;
    const span = chars.slice(start, index + 1);
    const box: Rect = [
      Math.min(...span.map(({ inlineRect }) => inlineRect[0])),
      Math.min(...span.map(({ inlineRect }) => inlineRect[1])),
      Math.max(...span.map(({ inlineRect }) => inlineRect[2])),
      Math.max(...span.map(({ inlineRect }) => inlineRect[3])),
    ];
    const d = rectsDist(box, [x, y, x, y]);
    if (d < distance) {
      distance = d;
      best = { from: start, to: index + 1 };
    }
    start = index + 1;
  }
  return best;
}

const SPAN_ENDS: Record<
  Exclude<PointerMode, "chars">,
  (char: StructuredChar) => boolean | undefined
> = {
  words: (char) => char.wordBreakAfter,
  lines: (char) => char.lineBreakAfter,
};

interface PageOffset {
  readonly pageIndex: number;
  readonly from: number;
  readonly to: number;
}

function endOffsets(
  end: SelectionEnd,
  mode: PointerMode,
  chars: readonly StructuredChar[],
): { from: number; to: number } {
  if ("offset" in end) {
    const offset = Math.min(Math.max(end.offset, 0), chars.length);
    return { from: offset, to: offset };
  }
  if ("glyph" in end) {
    const index = closestChar(chars, end);
    const offset = end.glyph === "end" ? index + 1 : index;
    return { from: offset, to: offset };
  }
  if (mode !== "chars") return closestSpan(chars, end, SPAN_ENDS[mode]);
  const offset = offsetAtPoint(chars, end);
  return { from: offset, to: offset };
}

function pointerRanges(
  { anchor, head, mode }: PointerSelection,
  pages: ReadonlyMap<number, StructuredPage>,
): PageRange[] | null {
  const charsOf = (pageIndex: number) =>
    readableChars(pages.get(pageIndex)?.chars ?? []);
  const anchorChars = charsOf(anchor.pageIndex);
  const headChars = charsOf(head.pageIndex);
  if (anchorChars.length === 0 || headChars.length === 0) return null;
  const a: PageOffset = {
    pageIndex: anchor.pageIndex,
    ...endOffsets(anchor, mode, anchorChars),
  };
  const h: PageOffset = {
    pageIndex: head.pageIndex,
    ...endOffsets(head, mode, headChars),
  };
  const forward =
    a.pageIndex < h.pageIndex ||
    (a.pageIndex === h.pageIndex && a.from <= h.from);
  const [first, last] = forward ? [a, h] : [h, a];
  const ranges: PageRange[] = [];
  for (
    let pageIndex = first.pageIndex;
    pageIndex <= last.pageIndex;
    pageIndex++
  ) {
    const chars = charsOf(pageIndex);
    const from = pageIndex === first.pageIndex ? first.from : 0;
    const to =
      pageIndex === last.pageIndex
        ? Math.max(last.to, pageIndex === first.pageIndex ? first.to : 0)
        : chars.length;
    if (from < to) ranges.push({ pageIndex, chars, from, to });
  }
  return ranges.length > 0 ? ranges : null;
}

function unitBounds(text: string): { starts: number[]; ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  let source = 0;
  for (const character of text) {
    for (const _ of getNormalizedUnits(character)) {
      starts.push(source);
      ends.push(source + character.length);
    }
    source += character.length;
  }
  return { starts, ends };
}

function layerOffset(
  layerText: string,
  { chars, offset }: { chars: readonly StructuredChar[]; offset: number },
  edge: "start" | "end",
): number {
  const reader = buildReaderUnitMap(chars);
  let unit = 0;
  for (const char of chars.slice(0, offset))
    if (!char.ignorable) unit += getNormalizedUnits(char.c).length;
  const dom = unitBounds(layerText);
  const toDom = alignTextUnits(
    reader.readerUnits,
    getNormalizedUnits(layerText),
  );
  const at = toDom[unit] ?? dom.starts.length;
  if (edge === "start")
    return at < dom.starts.length ? dom.starts[at]! : layerText.length;
  return at > 0 ? dom.ends[at - 1]! : 0;
}

export function layerRange(
  layerText: string,
  chars: readonly StructuredChar[],
  { from, to }: { readonly from: number; readonly to: number },
): { readonly start: number; readonly end: number } {
  return {
    start: layerOffset(layerText, { chars, offset: from }, "start"),
    end: layerOffset(layerText, { chars, offset: to }, "end"),
  };
}

function visibleRange(
  first: PageRange,
  last: PageRange,
  layers: ReadonlyMap<number, TextLayerSelection>,
): VisibleRange | null {
  const startLayer = layers.get(first.pageIndex);
  const endLayer = layers.get(last.pageIndex);
  if (!startLayer || !endLayer) return null;
  return {
    start: {
      pageIndex: first.pageIndex,
      offset: layerOffset(
        startLayer.layerText,
        { chars: first.chars, offset: first.from },
        "start",
      ),
    },
    end: {
      pageIndex: last.pageIndex,
      offset: layerOffset(
        endLayer.layerText,
        { chars: last.chars, offset: last.to },
        "end",
      ),
    },
  };
}

function placementOf(
  ranges: readonly PageRange[],
  via: Placement["via"],
  layers: ReadonlyMap<number, TextLayerSelection>,
): Placement | null {
  const annotatable = annotatableText(
    ranges.map(({ pageIndex, chars, from, to }) => ({
      pageIndex,
      ...textRange(chars, from, to),
    })),
  );
  if (!annotatable) return null;
  const { selected, trimmed } = annotatable;
  const rangeOn = (pageIndex: number) =>
    ranges.find((range) => range.pageIndex === pageIndex)!;
  const last = selected.pageIndex + (selected.nextPageRects ? 1 : 0);
  return {
    selected,
    via,
    trimmed,
    visible:
      via === "pointer" || trimmed
        ? visibleRange(rangeOn(selected.pageIndex), rangeOn(last), layers)
        : null,
  };
}

export const joinPages = (pages: readonly PageText[]): string =>
  pages
    .map(({ text }, at) => {
      const before = pages[at - 1];
      return !before || before.continuesWord
        ? text
        : lineJoin(before.text, text) + text;
    })
    .join("");

/** An annotation of Zotero covers one page, or that page and the next. */
export function annotatableText(
  pages: readonly PageText[],
): { readonly selected: SelectedText; readonly trimmed: boolean } | null {
  const placed = pages.filter(({ rects }) => rects.length > 0);
  const [first, spilled] = placed;
  if (!first) return null;
  const next = spilled?.pageIndex === first.pageIndex + 1 ? spilled : undefined;
  return {
    selected: {
      pageIndex: first.pageIndex,
      rects: [...first.rects],
      ...(next && { nextPageRects: [...next.rects] }),
      text: next ? joinPages([first, next]) : first.text,
    },
    trimmed: placed.length > (next ? 2 : 1),
  };
}

const glyphsOf = (text: string) =>
  getNormalizedUnits(text.replaceAll("-", "")).toSorted().join("");

/** The same glyphs, in any order, setting aside hyphens a line end may drop. */
function sameGlyphs(selected: string, text: string): boolean {
  return glyphsOf(selected) === glyphsOf(text);
}

/** `selectionTextMatches` sets aside only a "-" at a line end. */
const withOneHyphen = (text: string) => text.replaceAll("\u{2010}", "-");

interface PlacedLayer {
  readonly layer: TextLayerSelection;
  readonly chars: readonly StructuredChar[];
}

export function selectedRanges(
  selected: string,
  layers: readonly PlacedLayer[],
): readonly PageRange[] | null {
  if (layers.length === 0) return null;
  const quoted = (
    ranges: readonly PageRange[] | null,
    matches: (selected: string, text: string) => boolean,
  ) => {
    if (ranges === null || ranges.length === 0) return null;
    const text = ranges
      .map((range) => textRange(range.chars, range.from, range.to).text)
      .join("\n");
    return matches(withOneHyphen(selected), withOneHyphen(text))
      ? ranges
      : null;
  };
  const mapped = layers.map(({ layer, chars }) => mappedRange(layer, chars));
  const allMapped = mapped.every((range): range is PageRange => range !== null);
  const byRects = rangesByRects(layers);
  // The characters under the selection's rectangles may hold its glyphs in
  // reading order where the text layer holds them in another.
  return (
    quoted(allMapped ? mapped : null, selectionTextMatches) ??
    quoted(byRects, selectionTextMatches) ??
    quoted(byRects, sameGlyphs)
  );
}

/**
 * Places a native text selection on the page's characters. The text layer's
 * text, aligned with the characters, places it first; when the two texts
 * differ, the gesture's ends place it, as Zotero's reader does, and the
 * placement says where the native selection must move to show it.
 */
export function placeText(
  selection: TextSelection,
  pages: ReadonlyMap<number, StructuredPage>,
): Placement | null {
  const layers = selection.pages
    .toSorted((a, b) => a.pageIndex - b.pageIndex)
    .flatMap((layer) => {
      const page = pages.get(layer.pageIndex);
      return page ? [{ layer, chars: readableChars(page.chars) }] : [];
    });
  const layersByPage = new Map(
    selection.pages.map((layer) => [layer.pageIndex, layer]),
  );
  const byText = selectedRanges(selection.text, layers);
  const byTextPlaced = byText && placementOf(byText, "text", layersByPage);
  if (byTextPlaced) return byTextPlaced;
  if (!selection.pointer) return null;
  const byPointer = pointerRanges(selection.pointer, pages);
  return byPointer && placementOf(byPointer, "pointer", layersByPage);
}

export type RangeEnd = "start" | "end";

export interface PagePoint {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
}

export type RangeStep = "left" | "right" | "up" | "down";

export type RangeAdjustment = {
  readonly position: PdfRectsPosition;
  readonly end: RangeEnd;
} & (
  | {
      readonly point: PagePoint;
    }
  | { readonly step: RangeStep }
);

function rectsDist(
  [ax1, ay1, ax2, ay2]: Rect,
  [bx1, by1, bx2, by2]: Rect,
): number {
  const left = bx2 < ax1;
  const right = ax2 < bx1;
  const bottom = by2 < ay1;
  const top = ay2 < by1;
  if (top && left) return Math.hypot(ax1 - bx2, ay2 - by1);
  if (left && bottom) return Math.hypot(ax1 - bx2, ay1 - by2);
  if (bottom && right) return Math.hypot(ax2 - bx1, ay1 - by2);
  if (right && top) return Math.hypot(ax2 - bx1, ay2 - by1);
  if (left) return ax1 - bx2;
  if (right) return bx1 - ax2;
  if (bottom) return ay1 - by2;
  if (top) return by1 - ay2;
  return 0;
}

function offsetAtPoint(
  chars: readonly StructuredChar[],
  { x, y }: PagePoint,
): number {
  let closest = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, char] of chars.entries()) {
    const d = rectsDist(char.rect, [x, y, x, y]);
    if (d < distance) {
      distance = d;
      closest = index;
    }
  }
  const { rotation, rect } = chars[closest]!;
  const midX = rect[0] + (rect[2] - rect[0]) / 2;
  const midY = rect[1] + (rect[3] - rect[1]) / 2;
  const past =
    (rotation === 0 && x > midX) ||
    (rotation === 90 && y > midY) ||
    (rotation === 180 && x < midX) ||
    (rotation === 270 && y < midY);
  return past ? closest + 1 : closest;
}

function nextLineOffset(
  chars: readonly StructuredChar[],
  offset: number,
): number | null {
  const lineEnd = chars.findIndex(
    (char, index) => index >= offset && char.lineBreakAfter,
  );
  if (lineEnd === -1 || lineEnd === chars.length - 1) return chars.length;
  const nextEnd = chars.findIndex(
    (char, index) => index > lineEnd && char.lineBreakAfter,
  );
  return closestOnLine(chars, chars[offset]!.rect, [lineEnd + 1, nextEnd]);
}

function previousLineOffset(
  chars: readonly StructuredChar[],
  offset: number,
): number | null {
  const at = offset === chars.length ? offset - 1 : offset;
  const previousEnd = chars.findLastIndex(
    (char, index) => index < at && char.lineBreakAfter,
  );
  if (previousEnd === -1) return 0;
  const previousStart =
    chars.findLastIndex(
      (char, index) => index < previousEnd && char.lineBreakAfter,
    ) + 1;
  return closestOnLine(chars, chars[at]!.rect, [previousStart, previousEnd]);
}

function closestOnLine(
  chars: readonly StructuredChar[],
  rect: Rect,
  [start, end]: readonly [number, number],
): number | null {
  let closest: number | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = start; index <= end; index++) {
    const d = rectsDist(chars[index]!.rect, rect);
    if (d < distance) {
      distance = d;
      closest = index;
    }
  }
  return closest;
}

function steppedHead(
  head: number,
  step: RangeStep,
  [first, next]: readonly [
    readonly StructuredChar[],
    readonly StructuredChar[],
  ],
): number {
  const onNext = head > first.length;
  const chars = onNext ? next : first;
  const base = onNext ? first.length : 0;
  const local = head - base;
  if (step === "left" || (step === "up" && local === 0)) return head - 1;
  if (step === "up") {
    const moved = previousLineOffset(chars, local);
    return moved === null ? head : base + moved;
  }
  if (local === chars.length) {
    return !onNext && next.length > 0 ? head + 1 : head;
  }
  if (step === "right") return head + 1;
  const moved = nextLineOffset(chars, local);
  return moved === null ? head : base + moved;
}

/** Zotero 11 leaves tables, notes, page heads and page feet out of a highlight that runs across them. */
function linesWithoutRect(
  chars: readonly StructuredChar[],
  rects: readonly Rect[],
): StructuredChar[] {
  const without: StructuredChar[] = [];
  let line: StructuredChar[] = [];
  for (const [index, char] of chars.entries()) {
    line.push(char);
    if (!char.lineBreakAfter && index < chars.length - 1) continue;
    const covered = line.some(({ rect }) => {
      const centre = centreOf(rect);
      return rects.some((one) => intersects(centre, one));
    });
    if (!covered) without.push(...line);
    line = [];
  }
  return without;
}

export function adjustRange(
  adjustment: RangeAdjustment,
  pages: ReadonlyMap<number, StructuredPage>,
): SelectedText | null {
  const { position, end } = adjustment;
  const { pageIndex } = position;
  const point = "point" in adjustment ? adjustment.point : null;
  if (
    point &&
    point.pageIndex !== pageIndex &&
    point.pageIndex !== pageIndex + 1
  )
    return null;
  const first = pages.get(pageIndex)?.chars ?? [];
  const onFirst = offsetsByRects(first, position.rects);
  if (!onFirst) return null;
  const next = pages.get(pageIndex + 1)?.chars ?? [];
  const onNext = position.nextPageRects
    ? offsetsByRects(next, position.nextPageRects)
    : null;

  const from = onFirst.from;
  const to = onNext ? first.length + onNext.to : onFirst.to;
  let start = from;
  let stop = to;
  if (point) {
    let head: number;
    if (point.pageIndex === pageIndex) head = offsetAtPoint(first, point);
    else if (next.length > 0) head = first.length + offsetAtPoint(next, point);
    else return null;
    if (end === "end") stop = Math.max(head, from + 1);
    else {
      if (head >= first.length) return null;
      start = Math.min(head, to - 1);
    }
  } else if ("step" in adjustment) {
    const head = steppedHead(end === "end" ? to : from, adjustment.step, [
      first,
      next,
    ]);
    if (end === "end") {
      if (head <= from) return null;
      stop = head;
    } else {
      if (head < 0 || head >= first.length || head >= to) return null;
      start = head;
    }
  }

  const stored =
    start === from && stop === to
      ? { rects: [...position.rects], nextPageRects: position.nextPageRects }
      : null;
  const leftOut = new Set([
    ...linesWithoutRect(first.slice(from, to), position.rects),
    ...linesWithoutRect(
      next.slice(0, onNext?.to ?? 0),
      position.nextPageRects ?? [],
    ),
  ]);
  const rangeOf = (chars: readonly StructuredChar[]) => {
    const kept = chars.filter((char) => !leftOut.has(char));
    return textRange(kept, 0, kept.length);
  };
  const onPage = rangeOf(first.slice(start, stop));
  const spill =
    stop > first.length ? rangeOf(next.slice(0, stop - first.length)) : null;
  if (onPage.rects.length === 0) return null;
  return spill !== null && spill.rects.length > 0
    ? {
        pageIndex,
        rects: stored?.rects ?? onPage.rects,
        nextPageRects: stored?.nextPageRects
          ? [...stored.nextPageRects]
          : spill.rects,
        text: joinLines([onPage.text, spill.text]),
      }
    : { pageIndex, rects: stored?.rects ?? onPage.rects, text: onPage.text };
}

export function rectRotation(
  chars: readonly StructuredChar[],
  rect: Rect,
): number {
  const counts = new Map<number, number>();
  for (const { rect: box, rotation } of chars) {
    const x = box[0] + (box[2] - box[0]) / 2;
    const y = box[1] + (box[3] - box[1]) / 2;
    if (x >= rect[0] && x <= rect[2] && y >= rect[1] && y <= rect[3])
      counts.set(rotation, (counts.get(rotation) ?? 0) + 1);
  }
  let common = 0;
  let most = 0;
  for (const [rotation, count] of [...counts].toSorted(([a], [b]) => a - b)) {
    if (count >= most) {
      common = rotation;
      most = count;
    }
  }
  return common;
}
