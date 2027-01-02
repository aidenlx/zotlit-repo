import type { ReaderPage } from "#/core/types.ts";

import type {
  PagePoint,
  PageRange,
  Rect,
  TextLayerSelection,
  VisibleRange,
} from "@zotlit/pdf-structure";
import { textRange } from "@zotlit/pdf-structure";

import { pagePoint } from "#/core/annotations/annotations.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

export type TextPage = Pick<
  ReaderPage,
  "pageIndex" | "div" | "viewport" | "textLayer"
>;

const BLANK = /\s/u;

export function layersOf(
  range: Range,
  pages: readonly TextPage[],
): TextLayerSelection[] {
  return pages.flatMap((page) => {
    const { pageIndex, textLayer: layer } = page;
    const clamped = layer && clampToNode(range, layer);
    if (!layer || !clamped) return [];
    const within = range.cloneRange();
    within.selectNodeContents(layer);
    return [
      {
        pageIndex,
        layerText: layer.textContent,
        start:
          range.compareBoundaryPoints(range.START_TO_START, within) < 0
            ? null
            : textOffset(layer, clamped.startContainer, clamped.startOffset),
        end:
          range.compareBoundaryPoints(range.END_TO_END, within) > 0
            ? null
            : textOffset(layer, clamped.endContainer, clamped.endOffset),
        rects: pdfRectsOnPage(page, textBoxesOf(clamped, layer)),
      },
    ];
  });
}

export function pdfPointIn(
  page: TextPage,
  clientX: number,
  clientY: number,
): PagePoint {
  const [x, y] = pagePoint(page, clientX, clientY);
  return { pageIndex: page.pageIndex, x, y };
}

export function edgeGlyphCentre(
  range: Range,
  page: TextPage,
  edge: "start" | "end",
): (PagePoint & { glyph: "start" | "end" }) | null {
  const { textLayer: layer } = page;
  const clamped = layer && clampToNode(range, layer);
  if (!layer || !clamped) return null;
  const nodes = textNodesOf(layer).filter((node) =>
    clamped.intersectsNode(node),
  );
  if (edge === "end") nodes.reverse();
  for (const node of nodes) {
    const text = node.data;
    const from = node === clamped.startContainer ? clamped.startOffset : 0;
    const to = node === clamped.endContainer ? clamped.endOffset : text.length;
    const spans = Array.from(
      text.slice(from, to).matchAll(/./gsu),
      ({ 0: character, index }) => ({
        start: from + index,
        end: from + index + character.length,
        character,
      }),
    );
    if (edge === "end") spans.reverse();
    const glyph = spans.find(({ character }) => !BLANK.test(character));
    if (!glyph) continue;
    const part = layer.ownerDocument.createRange();
    part.setStart(node, glyph.start);
    part.setEnd(node, glyph.end);
    const [box] = part.getClientRects();
    if (!box) continue;
    const point = pdfPointIn(
      page,
      (box.left + box.right) / 2,
      (box.top + box.bottom) / 2,
    );
    return { ...point, glyph: edge };
  }
  return null;
}

export function rangeShowing(
  visible: VisibleRange,
  pages: readonly TextPage[],
): Range | null {
  const at = (
    { pageIndex, offset }: VisibleRange["start"],
    edge: "start" | "end",
  ) => {
    const layer = pages.find((one) => one.pageIndex === pageIndex)?.textLayer;
    return layer ? layerPosition(layer, offset, edge) : null;
  };
  const start = at(visible.start, "start");
  const end = at(visible.end, "end");
  if (!start || !end) return null;
  const range = start.node.ownerDocument!.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range.collapsed ? null : range;
}

/** About one line of body text: the text boxes of PDF.js stand taller than the glyphs. */
export const SHOWN_TOLERANCE_PDF = 12;

export function largestEdgeGap(
  range: Range,
  ranges: readonly PageRange[],
  pages: readonly TextPage[],
): number {
  const distanceOn = ({ pageIndex, chars, from, to }: PageRange) => {
    const page = pages.find((one) => one.pageIndex === pageIndex);
    const shown =
      page && boundsOf(pdfRectsOnPage(page, [...range.getClientRects()]));
    const placed = boundsOf(textRange(chars, from, to).rects);
    if (!shown || !placed) return Number.POSITIVE_INFINITY;
    return Math.max(...shown.map((edge, at) => Math.abs(edge - placed[at]!)));
  };
  return Math.max(distanceOn(ranges[0]!), distanceOn(ranges.at(-1)!));
}

function layerPosition(
  layer: HTMLElement,
  offset: number,
  prefer: "start" | "end",
): { node: Node; offset: number } {
  let start = 0;
  let last: Text | null = null;
  for (const text of textNodesOf(layer)) {
    const end = start + text.data.length;
    if (offset < end || (offset === end && prefer === "end"))
      return { node: text, offset: Math.max(offset - start, 0) };
    last = text;
    start = end;
  }
  return last
    ? { node: last, offset: last.data.length }
    : { node: layer, offset: 0 };
}

function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  return [
    Math.min(...rects.map(([x1]) => x1)),
    Math.min(...rects.map(([, y1]) => y1)),
    Math.max(...rects.map(([, , x2]) => x2)),
    Math.max(...rects.map(([, , , y2]) => y2)),
  ];
}

function textOffset(layer: HTMLElement, node: Node, offset: number): number {
  const before = layer.ownerDocument.createRange();
  before.setStart(layer, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

function textNodesOf(layer: HTMLElement): Text[] {
  const walker = layer.ownerDocument.createTreeWalker(
    layer,
    NodeFilter.SHOW_TEXT,
  );
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    nodes.push(node as Text);
  return nodes;
}

function textBoxesOf(range: Range, layer: HTMLElement): DOMRect[] {
  return textNodesOf(layer)
    .filter((node) => range.intersectsNode(node))
    .flatMap((node) => {
      const part = range.cloneRange();
      part.setStart(
        node,
        node === range.startContainer ? range.startOffset : 0,
      );
      part.setEnd(
        node,
        node === range.endContainer ? range.endOffset : node.length,
      );
      return [...part.getClientRects()];
    });
}

function clampToNode(range: Range, node: Node): Range | null {
  const within = range.cloneRange();
  within.selectNodeContents(node);
  if (range.compareBoundaryPoints(range.END_TO_START, within) >= 0) return null;
  if (range.compareBoundaryPoints(range.START_TO_END, within) <= 0) return null;
  const clamped = range.cloneRange();
  if (clamped.compareBoundaryPoints(clamped.START_TO_START, within) < 0)
    clamped.setStart(within.startContainer, within.startOffset);
  if (clamped.compareBoundaryPoints(clamped.END_TO_END, within) > 0)
    clamped.setEnd(within.endContainer, within.endOffset);
  return clamped.collapsed ? null : clamped;
}

function pdfRectsOnPage(page: TextPage, boxes: readonly DOMRect[]): Rect[] {
  const { div, viewport } = page;
  const { localX, localY } = clientFrame(div);
  return boxes.flatMap((box) => {
    const left = Math.max(localX(box.left), 0);
    const top = Math.max(localY(box.top), 0);
    const right = Math.min(localX(box.right), div.clientWidth);
    const bottom = Math.min(localY(box.bottom), div.clientHeight);
    if (right <= left || bottom <= top) return [];
    const [x1 = 0, y1 = 0] = viewport.convertToPdfPoint(
      left,
      bottom,
    ) as number[];
    const [x2 = 0, y2 = 0] = viewport.convertToPdfPoint(right, top) as number[];
    return [
      [
        Math.min(x1, x2),
        Math.min(y1, y2),
        Math.max(x1, x2),
        Math.max(y1, y2),
      ] as const,
    ];
  });
}
