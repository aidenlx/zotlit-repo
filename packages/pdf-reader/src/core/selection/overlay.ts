import type { TextEnd, TextSpan } from "#/core/selection/span.ts";
import type { PdfRect, ReaderPage } from "#/core/types.ts";

import type { StructuredChar } from "@zotlit/pdf-structure";
import { textRange } from "@zotlit/pdf-structure";

import { isEmpty, orderedEnds, rangeOnPage } from "#/core/selection/span.ts";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type HandleEnd = "start" | "end";

/** The edge of a character where a selection ends, on the screen. */
export interface Caret {
  /** At the top and at the bottom of the line, as the text runs. */
  readonly top: Point;
  readonly bottom: Point;
}

const TOUCH_SIZE = 44;
/** The touch area is off the line, so that a finger on the word beside a handle does not hold the handle. */
const TOUCH_OUTWARD = TOUCH_SIZE / 2;
const TOUCH_SIDEWARD = 12;
const DOT_SIZE = 12;
const LOUPE = { width: 144, height: 56, zoom: 1.6, above: 32 };
const BAR_GAP = 12;

/** Which way the text of a character runs in PDF coordinates. */
const DIRECTIONS: Readonly<Record<number, readonly [number, number]>> = {
  0: [1, 0],
  90: [0, 1],
  180: [-1, 0],
  270: [0, -1],
};

const middle = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

function toward(from: Point, to: Point): Point {
  const length = Math.max(Math.hypot(to.x - from.x, to.y - from.y), 1);
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

export function caretMiddle({ top, bottom }: Caret): Point {
  return middle(top, bottom);
}

function moveBox(
  element: HTMLElement,
  box: {
    readonly x: number;
    readonly y: number;
    readonly width?: number;
    readonly height?: number;
  },
): void {
  const { style } = element;
  style.left = `${box.x}px`;
  style.top = `${box.y}px`;
  if (box.width !== undefined) style.width = `${box.width}px`;
  if (box.height !== undefined) style.height = `${box.height}px`;
}

interface OverlayPages {
  page(pageIndex: number): ReaderPage | null;
  chars(pageIndex: number): readonly StructuredChar[] | null;
}

interface Handle {
  /** The touch area, which holds the other two. */
  readonly area: HTMLElement;
  readonly stem: HTMLElement;
  readonly dot: HTMLElement;
}

interface DrawnPage {
  readonly element: HTMLElement;
  readonly key: string;
}

/**
 * Draws a selection over the pages, in one element beside them. A page draws
 * its own layers again at any time, and a touch ends with no event when the
 * element where it began leaves the document.
 */
export class SelectionOverlay implements Disposable {
  readonly #scroller: HTMLElement;
  readonly #viewer: HTMLElement;
  readonly #pages: OverlayPages;
  readonly #element: HTMLElement;
  readonly #marks: HTMLElement;
  readonly #handles: Readonly<Record<HandleEnd, Handle>>;
  readonly #loupe: HTMLCanvasElement;
  readonly bar: HTMLElement;
  #drawn = new Map<number, DrawnPage>();

  constructor(scroller: HTMLElement, viewer: HTMLElement, pages: OverlayPages) {
    this.#scroller = scroller;
    this.#viewer = viewer;
    this.#pages = pages;
    this.#element = this.#part(
      "text-selection",
      "zpr:pointer-events-none zpr:absolute zpr:top-0 zpr:left-0 zpr:z-20 zpr:overflow-clip",
    );
    this.#marks = this.#part("selection-marks", "");
    this.#handles = { start: this.#handle("start"), end: this.#handle("end") };
    this.bar = this.#part(
      "selection-bar",
      "zpr:pointer-events-auto zpr:absolute",
    );
    this.#loupe = scroller.ownerDocument.createElement("canvas");
    this.#loupe.dataset.zprPart = "selection-loupe";
    this.#loupe.className =
      "zpr:absolute zpr:rounded-lg zpr:border zpr:border-border zpr:shadow-md";
    this.#loupe.hidden = true;
    this.#element.append(
      this.#marks,
      this.#handles.start.area,
      this.#handles.end.area,
      this.bar,
      this.#loupe,
    );
    scroller.append(this.#element);
  }

  handleAt(target: Element): HandleEnd | null {
    if (this.#handles.start.area.contains(target)) return "start";
    return this.#handles.end.area.contains(target) ? "end" : null;
  }

  draw(span: TextSpan | null, withHandles: boolean): void {
    const shown = span && !isEmpty(span) ? span : null;
    this.#element.hidden = shown === null;
    if (shown)
      moveBox(this.#element, {
        x: 0,
        y: 0,
        width: Math.max(this.#viewer.offsetWidth, this.#viewer.scrollWidth),
        height: this.#viewer.offsetHeight,
      });
    this.#drawMarks(shown);
    for (const end of ["start", "end"] as const) {
      const caret = shown && withHandles ? this.caret(shown, end) : null;
      const handle = this.#handles[end];
      handle.area.hidden = caret === null;
      if (caret) this.#placeHandle(handle, caret, end);
    }
  }

  /** In window coordinates. */
  caret(span: TextSpan, end: HandleEnd): Caret | null {
    const [first, last] = orderedEnds(span);
    const at = end === "start" ? first : last;
    const page = this.#pages.page(at.pageIndex);
    const chars = this.#pages.chars(at.pageIndex);
    if (!page || !chars || chars.length === 0) return null;
    const { char, side } = besideEnd(chars, at, end);
    const [x1, y1, x2, y2] = char.inlineRect;
    const [dx, dy] = DIRECTIONS[char.rotation] ?? DIRECTIONS[0]!;
    const along = side * (dx === 0 ? (y2 - y1) / 2 : (x2 - x1) / 2);
    const across = dx === 0 ? (x2 - x1) / 2 : (y2 - y1) / 2;
    const x = (x1 + x2) / 2 + dx * along;
    const y = (y1 + y2) / 2 + dy * along;
    const content = contentBox(page);
    const onScreen = (pdfX: number, pdfY: number): Point => {
      const [left = 0, top = 0] = page.viewport.convertToViewportPoint(
        pdfX,
        pdfY,
      ) as number[];
      return { x: content.left + left, y: content.top + top };
    };
    return {
      top: onScreen(x - dy * across, y + dx * across),
      bottom: onScreen(x + dy * across, y - dx * across),
    };
  }

  /** Puts the bar near the selection where the reader shows it, off the handles. */
  placeBar(span: TextSpan): void {
    const start = this.caret(span, "start");
    const end = this.caret(span, "end");
    if (!start || !end) return;
    const view = this.#scroller.getBoundingClientRect();
    const { width, height } = this.bar.getBoundingClientRect();
    const clear = TOUCH_SIZE / 2 + TOUCH_OUTWARD + BAR_GAP;
    const above = Math.min(start.top.y, start.bottom.y) - clear - height;
    const below = Math.max(end.top.y, end.bottom.y) + clear;
    const fits = (y: number) => y >= view.top && y + height <= view.bottom;
    const y = fits(above)
      ? above
      : fits(below)
        ? below
        : (view.top + view.bottom - height) / 2;
    const near = y === below ? end.top.x : start.top.x;
    const x = clamp(near - width / 2, [
      view.left + BAR_GAP,
      view.left + this.#scroller.clientWidth - width - BAR_GAP,
    ]);
    const origin = this.#element.getBoundingClientRect();
    moveBox(this.bar, { x: x - origin.left, y: y - origin.top });
  }

  /** Shows the text at a point, above the finger that covers it. */
  magnify(page: { readonly div: HTMLElement }, at: Point): void {
    const loupe = this.#loupe;
    const window = loupe.ownerDocument.defaultView;
    const context = loupe.getContext("2d");
    if (!window || !context) return;
    const ratio = window.devicePixelRatio;
    const { width, height, zoom, above } = LOUPE;
    loupe.hidden = false;
    loupe.width = width * ratio;
    loupe.height = height * ratio;
    const styles = window.getComputedStyle(page.div);
    context.fillStyle = styles.getPropertyValue("--zpr-page-background");
    context.fillRect(0, 0, loupe.width, loupe.height);
    const scale = zoom * ratio;
    for (const canvas of page.div.querySelectorAll<HTMLCanvasElement>(
      ".canvasWrapper canvas",
    )) {
      const box = canvas.getBoundingClientRect();
      context.drawImage(
        canvas,
        (box.left - at.x) * scale + loupe.width / 2,
        (box.top - at.y) * scale + loupe.height / 2,
        box.width * scale,
        box.height * scale,
      );
    }
    context.fillStyle = styles.getPropertyValue("--zpr-accent");
    context.fillRect(
      loupe.width / 2 - ratio,
      loupe.height / 4,
      2 * ratio,
      loupe.height / 2,
    );
    const bounds = this.#scroller.getBoundingClientRect();
    const origin = this.#element.getBoundingClientRect();
    moveBox(loupe, {
      x:
        clamp(at.x - width / 2, [bounds.left, bounds.right - width]) -
        origin.left,
      y: Math.max(at.y - above - height, bounds.top) - origin.top,
      width,
      height,
    });
  }

  hideLoupe(): void {
    this.#loupe.hidden = true;
  }

  [Symbol.dispose](): void {
    this.#element.remove();
  }

  #drawMarks(span: TextSpan | null): void {
    const drawn = this.#drawn;
    this.#drawn = new Map();
    if (span) {
      const [first, last] = orderedEnds(span);
      const origin = this.#element.getBoundingClientRect();
      for (let index = first.pageIndex; index <= last.pageIndex; index++) {
        const page = this.#pages.page(index);
        const chars = this.#pages.chars(index);
        if (!page || !chars) continue;
        const { from, to } = rangeOnPage(span, index, chars.length);
        const { rotation, width, height } = page.viewport;
        const key = `${from}-${to}-${rotation}`;
        const known = drawn.get(index);
        const element =
          known?.key === key
            ? known.element
            : this.#pageMarks(page, textRange(chars, from, to).rects);
        const content = contentBox(page);
        moveBox(element, {
          x: content.left - origin.left,
          y: content.top - origin.top,
          width,
          height,
        });
        this.#drawn.set(index, { element, key });
      }
    }
    this.#marks.replaceChildren(
      ...[...this.#drawn.values()].map(({ element }) => element),
    );
  }

  #pageMarks(page: ReaderPage, rects: readonly PdfRect[]): HTMLElement {
    const element = this.#part("selection-page", "zpr:absolute");
    for (const rect of rects) {
      const mark = this.#part(
        "selection-mark",
        "zpr:absolute zpr:bg-accent zpr:opacity-30",
      );
      Object.assign(mark.style, page.toBox(rect));
      element.append(mark);
    }
    return element;
  }

  #placeHandle(handle: Handle, { top, bottom }: Caret, end: HandleEnd): void {
    const [tip, tail] = end === "start" ? [top, bottom] : [bottom, top];
    const outward = toward(tail, tip);
    // A quarter turn from the outward direction leads away from the selected text, at both ends.
    const sideward = { x: outward.y, y: -outward.x };
    const area = {
      x:
        tip.x +
        outward.x * TOUCH_OUTWARD +
        sideward.x * TOUCH_SIDEWARD -
        TOUCH_SIZE / 2,
      y:
        tip.y +
        outward.y * TOUCH_OUTWARD +
        sideward.y * TOUCH_SIDEWARD -
        TOUCH_SIZE / 2,
    };
    const origin = this.#element.getBoundingClientRect();
    moveBox(handle.area, {
      x: area.x - origin.left,
      y: area.y - origin.top,
      width: TOUCH_SIZE,
      height: TOUCH_SIZE,
    });
    moveBox(handle.stem, {
      x: Math.min(top.x, bottom.x) - 1 - area.x,
      y: Math.min(top.y, bottom.y) - 1 - area.y,
      width: Math.abs(top.x - bottom.x) + 2,
      height: Math.abs(top.y - bottom.y) + 2,
    });
    moveBox(handle.dot, {
      x: tip.x + (outward.x * DOT_SIZE) / 2 - DOT_SIZE / 2 - area.x,
      y: tip.y + (outward.y * DOT_SIZE) / 2 - DOT_SIZE / 2 - area.y,
      width: DOT_SIZE,
      height: DOT_SIZE,
    });
  }

  #handle(end: HandleEnd): Handle {
    const area = this.#part(
      "selection-handle",
      "zpr:pointer-events-auto zpr:absolute zpr:touch-none",
    );
    area.dataset.end = end;
    const stem = this.#part(
      "selection-stem",
      "zpr:pointer-events-none zpr:absolute zpr:bg-accent",
    );
    const dot = this.#part(
      "selection-dot",
      "zpr:absolute zpr:rounded-full zpr:bg-accent",
    );
    area.append(stem, dot);
    return { area, stem, dot };
  }

  #part(name: string, className: string): HTMLElement {
    const element = this.#scroller.ownerDocument.createElement("div");
    element.dataset.zprPart = name;
    element.className = className;
    return element;
  }
}

function clamp(value: number, [low, high]: readonly [number, number]): number {
  return Math.max(low, Math.min(value, high));
}

/** The box of the page's content in the window, without its border. */
function contentBox({ div }: ReaderPage): { left: number; top: number } {
  const box = div.getBoundingClientRect();
  return { left: box.left + div.clientLeft, top: box.top + div.clientTop };
}

/** The character beside an end, on the selected side, and which of its edges the end is on. */
function besideEnd(
  chars: readonly StructuredChar[],
  { offset }: TextEnd,
  end: HandleEnd,
): { readonly char: StructuredChar; readonly side: 1 | -1 } {
  const after = chars[offset];
  const before = chars[offset - 1];
  return after && (end === "start" || !before)
    ? { char: after, side: -1 }
    : { char: before!, side: 1 };
}
