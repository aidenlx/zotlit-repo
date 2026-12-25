import type { Subpath } from "#/core/subpath/parse.ts";
import type { PassageMark } from "#/core/subpath/passage.ts";
import type { PdfRect, ReaderPage } from "#/core/types.ts";
import type { Destination, PageView } from "#/core/viewer/viewer.ts";

import { integerOf } from "#/core/subpath/parse.ts";

const HIGHLIGHT_LAYER = "zpr-highlight";
const PASSAGE_LAYER = "zpr-passage";
const SCROLL_MARGIN = 50;
const PDFJS_PAGE_TOP = -1;

export const PAGE_TOP: Destination = [null, { name: "FitBH" }, PDFJS_PAGE_TOP];

export function pageDestination(subpath: Subpath): Destination | null {
  if (subpath.page === null) return null;
  const parts = subpath.params.get("offset")?.split(",") ?? [];
  const [left, top, zoom] = [0, 1, 2].map((index) => integerOf(parts[index]));
  return zoom === null
    ? [subpath.page - 1, { name: "FitBH" }, top ?? PDFJS_PAGE_TOP]
    : [subpath.page - 1, { name: "XYZ" }, left, top, zoom];
}

export function viewerHash(subpath: Subpath): string | null {
  const kept: string[] = [];
  for (const key of ["zoom", "search"] as const) {
    const value = subpath[key];
    if (value) kept.push(`${key}=${value}`);
  }
  return kept.length > 0 ? kept.join("&") : null;
}

export type HighlightTarget =
  | {
      readonly kind: "text";
      readonly pageIndex: number;
      readonly range: readonly [number, number, number, number];
    }
  | {
      readonly kind: "passage";
      readonly pageIndex: number;
      readonly marks: ReadonlyMap<number, readonly PassageMark[]>;
    }
  | {
      readonly kind: "annotation";
      readonly pageIndex: number;
      readonly id: string;
    };

export function highlightOf(subpath: Subpath): HighlightTarget | null {
  if (subpath.page === null) return null;
  const pageIndex = subpath.page - 1;
  if (subpath.annotation !== null) {
    return { kind: "annotation", pageIndex, id: subpath.annotation };
  }
  if (subpath.selection !== null) {
    return { kind: "text", pageIndex, range: subpath.selection };
  }
  return null;
}

export function revealIn(container: HTMLElement, element: Element): void {
  const offset =
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    SCROLL_MARGIN;
  container.scrollTop += offset;
}

/** The room of the message bar over the lower edge. */
const BAR_ROOM = 120;

/**
 * The distance of a passage from the upper edge of the view: a third of the
 * view, so that the lines before it show. pdf.js counts the page that shows
 * most as the current one, so a passage near the end of its page goes lower.
 */
export function passageOffset({
  view,
  passage,
  below,
}: {
  /** The height of the view. */
  readonly view: number;
  /** The height of the passage. */
  readonly passage: number;
  /** From the top of the passage to the end of its page. */
  readonly below: number;
}): number {
  const wanted = Math.max(view / 3, view / 2 + SCROLL_MARGIN / 2 - below);
  return Math.max(
    Math.min(wanted, view - BAR_ROOM - passage),
    Math.min(SCROLL_MARGIN, view / 3),
  );
}

export function revealPassage(
  container: HTMLElement,
  {
    first,
    last,
    page,
  }: {
    readonly first: Element;
    readonly last: Element;
    readonly page: Element;
  },
): void {
  const { top } = first.getBoundingClientRect();
  const offset = passageOffset({
    view: container.clientHeight,
    passage: last.getBoundingClientRect().bottom - top,
    below: page.getBoundingClientRect().bottom - top,
  });
  container.scrollTop += top - container.getBoundingClientRect().top - offset;
}

export function scrollNearest(
  container: HTMLElement,
  element: Element,
  behavior: ScrollBehavior = "auto",
): void {
  const box = container.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const above = rect.top - box.top - container.clientTop;
  const below = above + rect.height - container.clientHeight;
  const top = above < 0 ? above : below > 0 ? Math.min(above, below) : 0;
  if (top !== 0) container.scrollBy({ top, behavior });
}

export interface Painted {
  readonly first: Element | null;
  /** For a passage only. */
  readonly last?: Element | null;
  clear(): void;
}

export function paintText(
  view: PageView,
  range: readonly [number, number, number, number],
): Painted {
  const [startDiv, startOffset, endDiv, endOffset] = range;
  const divs = view._textHighlighter.textDivs ?? [];
  const saved: [HTMLElement, string][] = [];
  let first: Element | null = null;
  for (let index = startDiv; index <= endDiv; index++) {
    const div = divs[index];
    if (!div?.isConnected) continue;
    const text = div.textContent ?? "";
    const start = index === startDiv ? startOffset : 0;
    const end = index === endDiv ? endOffset : text.length;
    if (start >= end) continue;
    const mark = div.ownerDocument.createElement("span");
    mark.dataset.zprHighlight = "text";
    mark.textContent = text.slice(start, end);
    saved.push([div, text]);
    div.replaceChildren(text.slice(0, start), mark, text.slice(end));
    first ??= mark;
  }
  return {
    first,
    clear: () => {
      for (const [div, text] of saved) div.textContent = text;
    },
  };
}

function markAt(
  page: ReaderPage,
  layer: HTMLElement,
  rect: PdfRect,
): HTMLElement {
  const box = page.toBox(rect);
  const mark = layer.ownerDocument.createElement("div");
  mark.className =
    "zpr:absolute zpr:left-(--zpr-box-left) zpr:top-(--zpr-box-top) zpr:w-(--zpr-box-width) zpr:h-(--zpr-box-height)";
  mark.style.setProperty("--zpr-box-left", box.left);
  mark.style.setProperty("--zpr-box-top", box.top);
  mark.style.setProperty("--zpr-box-width", box.width);
  mark.style.setProperty("--zpr-box-height", box.height);
  return mark;
}

export function paintPassage(
  page: ReaderPage,
  marks: readonly PassageMark[],
): Painted {
  const layer = page.layer(PASSAGE_LAYER, { order: "below-text" });
  const painted = marks.map(({ kind, rect }) => {
    const mark = markAt(page, layer, rect);
    mark.dataset.zprHighlight = kind;
    return mark;
  });
  layer.replaceChildren(...painted);
  return {
    first: painted[0] ?? null,
    last:
      painted[marks.findLastIndex(({ kind }) => kind === "passage")] ?? null,
    clear: () => layer.replaceChildren(),
  };
}

export async function paintAnnotation(
  page: ReaderPage,
  view: PageView,
  id: string,
): Promise<Painted | null> {
  const annotations = (await view.pdfPage?.getAnnotations()) as
    | readonly { readonly id: string; readonly rect: readonly number[] }[]
    | undefined;
  const annotation = annotations?.find((entry) => entry.id === id);
  if (!annotation) return null;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = annotation.rect;
  const layer = page.layer(HIGHLIGHT_LAYER);
  const mark = markAt(page, layer, [x1, y1, x2, y2]);
  mark.dataset.zprHighlight = "annotation";
  layer.replaceChildren(mark);
  return {
    first: mark,
    clear: () => {
      mark.remove();
    },
  };
}
