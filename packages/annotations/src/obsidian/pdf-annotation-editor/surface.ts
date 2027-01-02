import { Menu } from "obsidian";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import type { ReaderTextSelection } from "@zotlit/reader-api";

import { buildColorMenu } from "./color-menu.ts";
import type { PdfPoint } from "./geometry-edit.ts";
import type { PageBox, Point } from "./hit-test.ts";
import type { OverlayPageView } from "./render.ts";
import { pageUnitSize } from "./render.ts";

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

/**
 * Where a popup can anchor under a box that shows in a view: the point under
 * the box, held at the view's bottom edge when that edge cuts the box, or null
 * when no part of the box between `top` and the point lies in the view.
 */
export function anchorInView(
  viewEl: HTMLElement,
  { x, y }: Point,
  top: number,
): Point | null {
  const rect = viewEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (x < rect.left || x > rect.right) return null;
  if (y < rect.top || top >= rect.bottom) return null;
  return { x, y: Math.min(y, rect.bottom) };
}

export function nothingSelected(
  containerEl: HTMLElement,
  readerSelection: ReaderTextSelection,
): boolean {
  return selectionCollapsed(containerEl) && readerSelection.get() === null;
}

export function selectionCollapsed(containerEl: HTMLElement): boolean {
  const selection = containerEl.win.getSelection();
  if (!selection || selection.isCollapsed) return true;
  return !containerEl.contains(selection.anchorNode);
}

export function colorMenu(
  current: string | null,
  onPick: (hex: string) => void,
): Menu {
  const menu = new Menu();
  buildColorMenu(menu, { colors: [current], onSelect: onPick });
  return menu;
}

export function pageBoxOf(page: OverlayPageView): PageBox {
  const rect = pageContentBox(page.div);
  const unit = pageUnitSize(page);
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    unitWidth: unit.width,
    unitHeight: unit.height,
  };
}

export function drawnBoxOf(page: OverlayPageView): PageBox {
  const box = pageBoxOf(page);
  const overlay = page.div.querySelector(`.${themeHook.pdfAnnotationOverlay}`);
  if (!overlay) return box;
  const { left, top, width, height } = overlay.getBoundingClientRect();
  return { ...box, left, top, width, height };
}

export function unitsOf(box: PageBox, client: Point): Point {
  return {
    x: ((client.x - box.left) * box.unitWidth) / box.width,
    y: ((client.y - box.top) * box.unitHeight) / box.height,
  };
}

export function pdfPointOf(page: OverlayPageView, { x, y }: Point): PdfPoint {
  const { transform, scale } = page.viewport;
  return applyTransform(inverseTransform(transform)!, x * scale, y * scale);
}

export function pdfPointAt(page: OverlayPageView, client: Point): PdfPoint {
  return pdfPointOf(page, unitsOf(drawnBoxOf(page), client));
}

/**
 * The scroller of pages takes the capture, and no element around it: the
 * pdf.js `TouchManager` listens there, and drops the next touch when it does
 * not get the `pointerup` of this one.
 */
export function capturePress(
  pagesEl: HTMLElement | null,
  { pointerId }: PointerEvent,
): void {
  pagesEl?.setPointerCapture(pointerId);
}

export function releaseCapture(
  pagesEl: HTMLElement | null,
  held: { pointerId: number } | null,
): null {
  if (held && pagesEl?.hasPointerCapture(held.pointerId))
    pagesEl.releasePointerCapture(held.pointerId);
  return null;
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
