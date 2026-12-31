import { Effect } from "effect";

import type {
  PagePoint,
  Rect,
  SelectedText,
  TextLayerSelection,
} from "@zotlit/pdf-structure";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import type { Point } from "./hit-test.ts";
import type { OverlayPageView } from "./render.ts";

export interface ClientBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function pageContentBox(div: HTMLElement): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const rect = div.getBoundingClientRect();
  const { clientLeft: x, clientTop: y } = div;
  return {
    left: rect.left + x,
    top: rect.top + y,
    right: rect.right - x,
    bottom: rect.bottom - y,
    width: rect.width - 2 * x,
    height: rect.height - 2 * y,
  };
}

export interface SelectionPage extends TextLayerSelection {
  box: ClientBox;
  clientRects: readonly ClientBox[];
}

export function selectionPagesOf(
  range: Range,
  pages: readonly { pageIndex: number; view: OverlayPageView }[],
): SelectionPage[] {
  return pages.flatMap(({ pageIndex, view }) => {
    const layer = view.div.querySelector(".textLayer");
    const clamped = layer && clampToNode(range, layer);
    if (!layer || !clamped) return [];
    const within = range.cloneRange();
    within.selectNodeContents(layer);
    const box = pageContentBox(view.div);
    const clientRects = textBoxesOf(clamped, layer);
    return [
      {
        pageIndex,
        layerText: layer.textContent ?? "",
        start:
          range.compareBoundaryPoints(range.START_TO_START, within) < 0
            ? null
            : textOffset(layer, clamped.startContainer, clamped.startOffset),
        end:
          range.compareBoundaryPoints(range.END_TO_END, within) > 0
            ? null
            : textOffset(layer, clamped.endContainer, clamped.endOffset),
        rects: pdfRectsOf(box, view.viewport.transform, clientRects),
        box,
        clientRects,
      },
    ];
  });
}

export function textLayerOf(view: OverlayPageView): Element | null {
  return view.div.querySelector(".textLayer");
}

/** The PDF point under a client point, in the page's own coordinates. */
export function pagePointOf(
  { pageIndex, view }: { pageIndex: number; view: OverlayPageView },
  { x, y }: Point,
): PagePoint | null {
  const inverse = inverseTransform(view.viewport.transform);
  if (!inverse) return null;
  const box = pageContentBox(view.div);
  const [px, py] = applyTransform(inverse, x - box.left, y - box.top);
  return { pageIndex, x: px, y: py };
}

const BLANK = /\s/u;

/**
 * The centre of the first (or last) glyph a range holds in a page's text
 * layer, as a PDF point: where the native selection starts or ends.
 */
export function edgeGlyph(
  range: Range,
  page: { pageIndex: number; view: OverlayPageView },
  edge: "start" | "end",
): (PagePoint & { glyph: "start" | "end" }) | null {
  const layer = textLayerOf(page.view);
  const clamped = layer && clampToNode(range, layer);
  if (!layer || !clamped) return null;
  const nodes: Text[] = [];
  const walker = layer.doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (clamped.intersectsNode(node)) nodes.push(node as Text);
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
    const part = layer.doc.createRange();
    part.setStart(node, glyph.start);
    part.setEnd(node, glyph.end);
    const [box] = part.getClientRects();
    if (!box) continue;
    const point = pagePointOf(page, {
      x: (box.left + box.right) / 2,
      y: (box.top + box.bottom) / 2,
    });
    return point && { ...point, glyph: edge };
  }
  return null;
}

/** The DOM position of an offset into a text layer's text. */
export function layerPosition(
  layer: Node,
  offset: number,
  prefer: "start" | "end",
): { node: Node; offset: number } {
  const walker = layer.doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let start = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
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

/**
 * How far a range's highlight on a page lies from rectangles saved there, in
 * PDF units: the largest gap between the edges of their bounding boxes.
 */
export function distanceFrom(
  range: Range,
  { view }: { view: OverlayPageView },
  rects: readonly Rect[],
): number {
  const drawn = boundsOf(
    pdfRectsOf(pageContentBox(view.div), view.viewport.transform, [
      ...range.getClientRects(),
    ]),
  );
  const saved = boundsOf(rects);
  if (!drawn || !saved) return Number.POSITIVE_INFINITY;
  return Math.max(...drawn.map((edge, at) => Math.abs(edge - saved[at]!)));
}

/**
 * How far, in PDF units, the selection the reader shows may lie from the
 * rectangles a pointer placement saves. The text layer's boxes stand taller
 * than the glyphs, so even a selection saved exactly as shown measures up to
 * 12.7 units away (99.9th percentile of the probe's text placements); one line
 * of body text is about 12 units.
 */
export const SHOWN_TOLERANCE = 12;

/**
 * How far a range's highlight lies from a selection's saved rectangles: the
 * larger of its distances on the first page and on the next.
 */
export function selectionDistance(
  range: Range,
  pages: readonly { pageIndex: number; view: OverlayPageView }[],
  {
    pageIndex,
    rects,
    nextPageRects,
  }: Pick<SelectedText, "pageIndex" | "rects" | "nextPageRects">,
): number {
  const pageOf = (index: number) =>
    pages.find((one) => one.pageIndex === index);
  const first = pageOf(pageIndex);
  if (!first) return Number.POSITIVE_INFINITY;
  const near = distanceFrom(range, first, rects);
  if (nextPageRects === undefined || nextPageRects.length === 0) return near;
  const next = pageOf(pageIndex + 1);
  return Math.max(
    near,
    next ? distanceFrom(range, next, nextPageRects) : Number.POSITIVE_INFINITY,
  );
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

function textOffset(layer: Node, node: Node, offset: number): number {
  const before = layer.doc.createRange();
  before.setStart(layer, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

function textBoxesOf(range: Range, layer: Node): ClientBox[] {
  const boxes: ClientBox[] = [];
  const walker = layer.doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const part = range.cloneRange();
    part.setStart(node, node === range.startContainer ? range.startOffset : 0);
    part.setEnd(
      node,
      node === range.endContainer ? range.endOffset : node.nodeValue!.length,
    );
    for (const rect of part.getClientRects()) boxes.push(boxOf(rect));
  }
  return boxes;
}

function clampToNode(range: Range, node: Node): Range | null {
  const within = range.cloneRange();
  within.selectNodeContents(node);
  if (range.compareBoundaryPoints(range.END_TO_START, within) >= 0) return null;
  if (range.compareBoundaryPoints(range.START_TO_END, within) <= 0) return null;

  const clamped = range.cloneRange();
  if (clamped.compareBoundaryPoints(clamped.START_TO_START, within) < 0) {
    clamped.setStart(within.startContainer, within.startOffset);
  }
  if (clamped.compareBoundaryPoints(clamped.END_TO_END, within) > 0) {
    clamped.setEnd(within.endContainer, within.endOffset);
  }
  return clamped.collapsed ? null : clamped;
}

function boxOf(rect: DOMRect): ClientBox {
  const { left, top, right, bottom } = rect;
  return { left, top, right, bottom };
}

/** Client boxes as rectangles of the page, cut at its edges. */
export function pdfRectsOf(
  box: ClientBox,
  transform: readonly number[],
  rects: readonly ClientBox[],
): Rect[] {
  const inverse = inverseTransform(transform);
  if (!inverse) {
    Effect.runSyncWith(logServices)(
      Effect.logDebug("PDF page viewport carries no invertible transform").pipe(
        withLogCategory("pdf-annotation-editor"),
      ),
    );
    return [];
  }
  return rects.flatMap((rect) => {
    const clipped = clip(rect, box);
    if (!clipped) return [];
    const [x1, y1] = applyTransform(
      inverse,
      clipped.left - box.left,
      clipped.bottom - box.top,
    );
    const [x2, y2] = applyTransform(
      inverse,
      clipped.right - box.left,
      clipped.top - box.top,
    );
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

function clip(rect: ClientBox, box: ClientBox): ClientBox | null {
  const clipped = {
    left: Math.max(rect.left, box.left),
    top: Math.max(rect.top, box.top),
    right: Math.min(rect.right, box.right),
    bottom: Math.min(rect.bottom, box.bottom),
  };
  const empty = clipped.right <= clipped.left || clipped.bottom <= clipped.top;
  return empty ? null : clipped;
}

// Adapted from Mozilla PDF.js `src/shared/util.js` (v5.3.31), © Mozilla Foundation, Apache License 2.0. See NOTICE.
export function inverseTransform(
  transform: readonly number[],
): readonly number[] | null {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = transform;
  const determinant = a * d - b * c;
  if (determinant === 0) return null;
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - e * d) / determinant,
    (e * b - f * a) / determinant,
  ];
}

export function applyTransform(
  [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0]: readonly number[],
  x: number,
  y: number,
): [number, number] {
  return [a * x + c * y + e, b * x + d * y + f];
}
