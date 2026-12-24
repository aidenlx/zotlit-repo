import { Menu } from "obsidian";

import { menuSections } from "@zotlit/obsidian-kit/menu-events.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ReaderTextSelection } from "@zotlit/reader-api";

import { annotationColorMenu, buildColorMenu } from "./color-menu.ts";
import type { PdfPoint } from "./geometry-edit.ts";
import type { PageBox, Point } from "./hit-test.ts";
import type { OverlayPageView } from "./render.ts";
import { pageUnitSize } from "./render.ts";
import { applyTransform, inverseTransform } from "./selection-capture.ts";
import type { InkWidth, TextFontSize } from "./tools.ts";
import { INK_WIDTHS, TEXT_FONT_SIZES } from "./tools.ts";

const SECTION = menuSections(annotationColorMenu);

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

export function nothingSelected(
  containerEl: HTMLElement,
  readerSelection: ReaderTextSelection | null,
): boolean {
  return (
    selectionCollapsed(containerEl) && (readerSelection?.get() ?? null) === null
  );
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

export function addInkWidths(
  menu: Menu,
  current: InkWidth,
  onPick: (width: InkWidth) => void,
): void {
  menu.setNoIcon();
  menu.addItem((item) =>
    item
      .setSection(SECTION["ink-width"])
      .setTitle(m.pdf_toolbar_ink_width())
      .setIsLabel(true),
  );
  for (const width of INK_WIDTHS) {
    menu.addItem((item) =>
      item
        .setSection(SECTION["ink-width"])
        .setTitle(m.pdf_toolbar_ink_width_step({ width: String(width) }))
        .setChecked(width === current)
        .onClick(() => onPick(width)),
    );
  }
}

export function addTextFontSizes(
  menu: Menu,
  current: TextFontSize,
  onPick: (size: TextFontSize) => void,
): void {
  menu.setNoIcon();
  menu.addItem((item) =>
    item
      .setSection(SECTION["font-size"])
      .setTitle(m.pdf_toolbar_text_font_size())
      .setIsLabel(true),
  );
  for (const size of TEXT_FONT_SIZES) {
    menu.addItem((item) =>
      item
        .setSection(SECTION["font-size"])
        .setTitle(m.pdf_toolbar_text_font_size_step({ size: String(size) }))
        .setChecked(size === current)
        .onClick(() => onPick(size)),
    );
  }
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
