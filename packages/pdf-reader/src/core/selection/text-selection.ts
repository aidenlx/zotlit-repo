import type { PdfAnnotation } from "#/core/annotations/annotations.ts";
import type { Held } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { HandleEnd, Point } from "#/core/selection/overlay.ts";
import type { TextEnd, TextSpan } from "#/core/selection/span.ts";
import type { ContextTarget, SelectedText } from "#/core/types.ts";
import type { PageRegistry } from "#/core/viewer/pages.ts";
import type { PageView, ReaderViewer } from "#/core/viewer/viewer.ts";
import * as Effect from "effect/Effect";

import {
  layerRange,
  nearestChar,
  offsetBeside,
  textRange,
  wordAt,
} from "@zotlit/pdf-structure";

import { pagePoint } from "#/core/annotations/annotations.ts";
import { forkIn, reportFailure } from "#/core/internal/scheduler.ts";
import { renderBar } from "#/core/selection/bar.tsx";
import { caretMiddle, SelectionOverlay } from "#/core/selection/overlay.ts";
import { PageChars } from "#/core/selection/page-chars.ts";
import {
  acrossWords,
  compareEnds,
  contains,
  headChar,
  isEmpty,
  orderedEnds,
  rangeOnPage,
} from "#/core/selection/span.ts";

const LONG_PRESS_MS = 500;
const TOUCH_SLOP = 10;
const MOUSE_SLOP = 3;
/** The farthest that a long press reaches for a word, in CSS pixels. */
const REACH = 24;
const SCROLL_EDGE = 48;
const SCROLL_STEP = 14;

const OWN_PRESS =
  "a, button, input, textarea, select, [data-zpr-part='annotation-popup']";

type State =
  | { readonly kind: "idle" }
  | {
      readonly kind: "pressing";
      readonly press: PointerEvent;
      readonly kept: TextSpan | null;
    }
  | {
      readonly kind: "dragging";
      readonly pointerId: number;
      readonly by: "word" | "character";
      readonly origin: TextSpan;
      readonly span: TextSpan;
      readonly began: Point;
      /** From the finger to the end that it moves. */
      readonly grip: Point;
      /** Where the finger moved to, or null while it rests where the drag began. */
      readonly finger: Point | null;
    }
  | { readonly kind: "selected"; readonly span: TextSpan };

export interface TextSelectionDeps {
  readonly host: ReaderHost;
  readonly viewer: ReaderViewer;
  readonly pages: PageRegistry;
  readonly scroller: HTMLElement;
  readonly viewerEl: HTMLElement;
  held(): Held | null;
  annotationAt(
    view: PageView,
    clientX: number,
    clientY: number,
  ): Promise<PdfAnnotation | null>;
  /** The selection changed and no finger moves it. */
  settled(selected: SelectedText | null): void;
  /** Opens the menu of a long press that selected no text. */
  contextMenu(event: MouseEvent): void;
  showMenu(target: ContextTarget, at: HTMLElement): void;
}

const pointOf = ({ clientX, clientY }: MouseEvent): Point => ({
  x: clientX,
  y: clientY,
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The text selection that the Reader makes itself, where the host turns off the one of the system. */
export class ReaderSelection implements Disposable {
  readonly #deps: TextSelectionDeps;
  readonly #text = new PageChars();
  readonly #overlay: SelectionOverlay;
  readonly #resize: ResizeObserver;
  readonly #window: Window & typeof globalThis;
  #state: State = { kind: "idle" };
  #timer = 0;
  #frame = 0;
  #otherControls = 0;

  constructor(deps: TextSelectionDeps) {
    this.#deps = deps;
    const { scroller, viewerEl, viewer, pages } = deps;
    this.#window = scroller.ownerDocument.defaultView!;
    this.#overlay = new SelectionOverlay(scroller, viewerEl, {
      page: (pageIndex) => pages.page(pageIndex),
      chars: (pageIndex) => this.#text.get(pageIndex),
    });
    this.#resize = new this.#window.ResizeObserver(() => this.draw());
    this.#resize.observe(viewerEl);
    const { signal } = viewer;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => scroller.addEventListener(type, listener, { signal, passive: false });
    on("pointerdown", (event) => this.#down(event));
    on("touchstart", (event) => {
      if (event.touches.length > 1) this.#stop();
    });
    on("touchmove", (event) => {
      if (this.#state.kind === "dragging" && event.cancelable)
        event.preventDefault();
    });
    this.#followPointers(scroller.ownerDocument, signal);
  }

  /** A drag can leave the pages, and a page can drop the element where it began. */
  #followPointers(document: Document, signal: AbortSignal): void {
    const options = { signal, capture: true };
    document.addEventListener(
      "pointermove",
      (event) => this.#move(event),
      options,
    );
    document.addEventListener("pointerup", (event) => this.#up(event), options);
    document.addEventListener(
      "pointercancel",
      (event) => this.#cancel(event),
      options,
    );
  }

  get #span(): TextSpan | null {
    const state = this.#state;
    switch (state.kind) {
      case "idle":
        return null;
      case "pressing":
        return state.kept;
      case "dragging":
      case "selected":
        return state.span;
    }
  }

  clear(): boolean {
    const had = this.#span !== null;
    this.#settle(null);
    return had;
  }

  endOn(pageIndex: number): void {
    const state = this.#state;
    const length = this.#text.get(pageIndex)?.length;
    if (state.kind !== "selected" || length === undefined) return;
    const [first, last] = orderedEnds(state.span);
    if (last.pageIndex > pageIndex)
      this.#settle({ anchor: first, head: { pageIndex, offset: length } });
  }

  /** Forgets the text of the document that closes. */
  reset(): void {
    this.#settle(null);
    this.#text.clear();
  }

  /** Hides the Reader's own controls until the caller ends it. */
  takeControls(): () => void {
    this.#otherControls++;
    this.draw();
    let taken = true;
    return () => {
      if (!taken) return;
      taken = false;
      this.#otherControls--;
      this.draw();
    };
  }

  /** Whether the event belongs to a gesture that selects text, so that it opens no menu now. */
  holdsMenu(event: MouseEvent): boolean {
    const state = this.#state;
    if (state.kind === "dragging") return true;
    if (state.kind !== "pressing" || state.press.pointerType === "mouse")
      return false;
    this.#hold(state.press, event);
    return true;
  }

  async menuTarget(): Promise<ContextTarget | null> {
    const span = this.#span;
    const held = this.#deps.held();
    if (!span || !held) return null;
    const selected = this.#selectedText(span);
    const [first, last] = orderedEnds(span);
    const { pageIndex } = first;
    const view = this.#deps.viewer.pageView(pageIndex);
    const chars = this.#text.get(pageIndex);
    const mapped =
      view && chars && last.pageIndex === pageIndex
        ? await held.links.linkText(view, (layerText) =>
            layerRange(layerText, chars, {
              from: first.offset,
              to: last.offset,
            }),
          )
        : null;
    const page = `#page=${pageIndex + 1}`;
    return {
      kind: "text",
      text: selected.text,
      pageIndex,
      subpath: mapped ? `${page}&selection=${mapped.join(",")}` : page,
    };
  }

  draw(): void {
    const state = this.#state;
    const span = this.#span;
    this.#overlay.draw(
      span,
      !(state.kind === "dragging" && state.by === "word"),
    );
    const barFor =
      state.kind === "selected" && this.#otherControls === 0
        ? state.span
        : null;
    const { host } = this.#deps;
    renderBar(
      this.#overlay.bar,
      host,
      barFor && {
        copy: () => host.copy(this.#selectedText(barFor).text),
        more: (button) => this.#openMenu(button),
      },
    );
    if (barFor) this.#overlay.placeBar(barFor);
  }

  [Symbol.dispose](): void {
    this.#window.clearTimeout(this.#timer);
    this.#window.cancelAnimationFrame(this.#frame);
    this.#resize.disconnect();
    renderBar(this.#overlay.bar, this.#deps.host, null);
    this.#overlay[Symbol.dispose]();
  }

  #down(event: PointerEvent): void {
    // The touch before this one can have ended with no event.
    this.#stop();
    if (event.button !== 0 || event.ctrlKey) return;
    const target = event.target as Element;
    const end = this.#overlay.handleAt(target);
    if (end) {
      this.#grab(event, end);
      return;
    }
    if (this.#overlay.bar.contains(target) || target.closest(OWN_PRESS)) return;
    const view = this.#pageUnder(pointOf(event));
    if (!view) return;
    this.#state = { kind: "pressing", press: event, kept: this.#span };
    this.#load([view.id - 1], () => {});
    if (event.pointerType === "mouse") return;
    this.#timer = this.#window.setTimeout(
      () => this.#hold(event),
      LONG_PRESS_MS,
    );
  }

  #grab(event: PointerEvent, end: HandleEnd): void {
    const span = this.#span;
    const caret = span && this.#overlay.caret(span, end);
    if (!caret) return;
    const [first, last] = orderedEnds(span);
    const [anchor, head] = end === "start" ? [last, first] : [first, last];
    const began = pointOf(event);
    const at = caretMiddle(caret);
    this.#drag({
      kind: "dragging",
      pointerId: event.pointerId,
      by: "character",
      origin: { anchor, head: anchor },
      span: { anchor, head },
      began,
      grip: { x: at.x - began.x, y: at.y - began.y },
      finger: null,
    });
  }

  #drag(state: State & { readonly kind: "dragging" }): void {
    this.#window.clearTimeout(this.#timer);
    this.#state = state;
    this.#deps.settled(null);
    this.draw();
  }

  /** The finger rested long enough: it selects the word under it, or the press keeps its menu. */
  #hold(press: PointerEvent, menu?: MouseEvent): void {
    this.#window.clearTimeout(this.#timer);
    const point = pointOf(press);
    const view = this.#pageUnder(point);
    const held = this.#deps.held();
    if (!view || !held) return;
    const pageIndex = view.id - 1;
    const flow = Effect.gen({ self: this }, function* () {
      yield* Effect.promise(() =>
        this.#text.load(held.lease.document, pageIndex),
      );
      const annotation = yield* Effect.promise(() =>
        this.#deps.annotationAt(view, press.clientX, press.clientY),
      );
      const state = this.#state;
      if (state.kind !== "pressing" || state.press !== press) return;
      const word =
        annotation || press.defaultPrevented
          ? null
          : this.#wordNear(view, point);
      if (!word || (state.kept && contains(state.kept, word))) {
        this.#settle(state.kept);
        if (menu) this.#deps.contextMenu(menu);
        return;
      }
      this.#drag({
        kind: "dragging",
        pointerId: press.pointerId,
        by: "word",
        origin: word,
        span: word,
        began: point,
        grip: { x: 0, y: 0 },
        finger: null,
      });
    });
    this.#fork(held, flow);
  }

  #move(event: PointerEvent): void {
    const state = this.#state;
    const point = pointOf(event);
    if (state.kind === "pressing") {
      const { press } = state;
      if (press.pointerId !== event.pointerId) return;
      const mouse = press.pointerType === "mouse";
      const slop = mouse ? MOUSE_SLOP : TOUCH_SLOP;
      if (distance(point, pointOf(press)) <= slop) return;
      if (!mouse || press.defaultPrevented) {
        this.#stop();
        return;
      }
      const end = this.#endNear(pointOf(press));
      if (!end) return;
      const origin = { anchor: end, head: end };
      this.#drag({
        kind: "dragging",
        pointerId: event.pointerId,
        by: "character",
        origin,
        span: origin,
        began: pointOf(press),
        grip: { x: 0, y: 0 },
        finger: point,
      });
      this.#extend();
      return;
    }
    if (state.kind !== "dragging" || state.pointerId !== event.pointerId)
      return;
    if (
      state.by === "word" &&
      !state.finger &&
      distance(point, state.began) <= TOUCH_SLOP
    )
      return;
    this.#state = { ...state, finger: point };
    this.#extend();
    this.#scrollAtEdge();
  }

  #up(event: PointerEvent): void {
    const state = this.#state;
    if (state.kind === "pressing" && state.press.pointerId === event.pointerId)
      this.#settle(null);
    if (state.kind === "dragging" && state.pointerId === event.pointerId)
      this.#stop();
  }

  #cancel(event: PointerEvent): void {
    const state = this.#state;
    const pointerId =
      state.kind === "pressing"
        ? state.press.pointerId
        : state.kind === "dragging"
          ? state.pointerId
          : null;
    if (pointerId === event.pointerId) this.#stop();
  }

  /** Ends the gesture and keeps what is selected. */
  #stop(): void {
    if (this.#state.kind === "pressing" || this.#state.kind === "dragging")
      this.#settle(this.#span);
  }

  #settle(span: TextSpan | null): void {
    const before = this.#state;
    this.#window.clearTimeout(this.#timer);
    this.#window.cancelAnimationFrame(this.#frame);
    this.#state =
      span && !isEmpty(span) ? { kind: "selected", span } : { kind: "idle" };
    this.#overlay.hideLoupe();
    if (before.kind === "idle" && this.#state.kind === "idle") return;
    this.draw();
    if (before.kind === "pressing" && before.kept === span) return;
    this.#deps.settled(
      this.#state.kind === "selected" ? this.#selectedText(span!) : null,
    );
  }

  #extend(): void {
    const state = this.#state;
    if (state.kind !== "dragging" || !state.finger) return;
    const point = {
      x: state.finger.x + state.grip.x,
      y: state.finger.y + state.grip.y,
    };
    const view = this.#pageUnder(point);
    if (!view) return;
    this.#overlay.magnify(view, point);
    const pageIndex = view.id - 1;
    const { anchor } = state.origin;
    const missing: number[] = [];
    for (
      let index = Math.min(anchor.pageIndex, pageIndex);
      index <= Math.max(anchor.pageIndex, pageIndex);
      index++
    )
      if (!this.#text.get(index)) missing.push(index);
    if (missing.length > 0) {
      this.#load(missing, () => this.#extend());
      return;
    }
    const chars = this.#text.get(pageIndex)!;
    const [x, y] = pagePoint(view, point.x, point.y);
    const from =
      state.span.head.pageIndex === pageIndex
        ? headChar(state.span)
        : undefined;
    const near = nearestChar(chars, { x, y }, from);
    if (!near) return;
    if (state.by === "word") {
      const { from: start, to } = wordAt(chars, near.index);
      this.#moveTo(
        acrossWords(state.origin, {
          anchor: { pageIndex, offset: start },
          head: { pageIndex, offset: to },
        }),
      );
      return;
    }
    const head = {
      pageIndex,
      offset: offsetBeside(chars, near.index, { x, y }),
    };
    if (compareEnds(anchor, head) !== 0) this.#moveTo({ anchor, head });
  }

  #moveTo(span: TextSpan): void {
    const state = this.#state;
    if (state.kind !== "dragging") return;
    if (
      compareEnds(state.span.anchor, span.anchor) === 0 &&
      compareEnds(state.span.head, span.head) === 0
    )
      return;
    this.#state = { ...state, span };
    this.draw();
  }

  /** Scrolls while the finger is near the top or the bottom of the view. */
  #scrollAtEdge(): void {
    this.#window.cancelAnimationFrame(this.#frame);
    const state = this.#state;
    if (state.kind !== "dragging" || !state.finger) return;
    const { scroller } = this.#deps;
    const { top, bottom } = scroller.getBoundingClientRect();
    const { y } = state.finger;
    const depth =
      Math.max(0, y - (bottom - SCROLL_EDGE)) -
      Math.max(0, top + SCROLL_EDGE - y);
    if (depth === 0) return;
    this.#frame = this.#window.requestAnimationFrame(() => {
      const before = scroller.scrollTop;
      const share = Math.max(-1, Math.min(depth / SCROLL_EDGE, 1));
      scroller.scrollTop += Math.sign(share) + share * SCROLL_STEP;
      if (scroller.scrollTop === before) return;
      this.#extend();
      this.#scrollAtEdge();
    });
  }

  #openMenu(button: HTMLElement): void {
    const held = this.#deps.held();
    if (!held) return;
    this.#fork(
      held,
      Effect.promise(() => this.menuTarget()).pipe(
        Effect.map((target) => {
          if (target) this.#deps.showMenu(target, button);
        }),
      ),
    );
  }

  #wordNear(view: PageView, point: Point): TextSpan | null {
    const pageIndex = view.id - 1;
    const chars = this.#text.get(pageIndex);
    const [x, y] = pagePoint(view, point.x, point.y);
    const near = chars && nearestChar(chars, { x, y });
    if (!near || near.distance * view.viewport.scale > REACH) return null;
    const { from, to } = wordAt(chars, near.index);
    return {
      anchor: { pageIndex, offset: from },
      head: { pageIndex, offset: to },
    };
  }

  #endNear(point: Point): TextEnd | null {
    const view = this.#pageUnder(point);
    const chars = view && this.#text.get(view.id - 1);
    if (!chars) return null;
    const [x, y] = pagePoint(view, point.x, point.y);
    const near = nearestChar(chars, { x, y });
    return (
      near && {
        pageIndex: view.id - 1,
        offset: offsetBeside(chars, near.index, { x, y }),
      }
    );
  }

  #pageUnder({ x, y }: Point): PageView | null {
    let nearest: PageView | null = null;
    let least = Number.POSITIVE_INFINITY;
    for (const view of this.#deps.viewer.visiblePages()) {
      const box = view.div.getBoundingClientRect();
      const away = Math.hypot(
        Math.max(box.left - x, x - box.right, 0),
        Math.max(box.top - y, y - box.bottom, 0),
      );
      if (away >= least) continue;
      least = away;
      nearest = view;
    }
    return nearest;
  }

  #selectedText(span: TextSpan): SelectedText {
    const [first, last] = orderedEnds(span);
    const pages: SelectedText["pages"][number][] = [];
    for (let index = first.pageIndex; index <= last.pageIndex; index++) {
      const chars = this.#text.get(index);
      if (!chars) continue;
      const { from, to } = rangeOnPage(span, index, chars.length);
      const part = textRange(chars, from, to);
      if (part.rects.length > 0) pages.push({ pageIndex: index, ...part });
    }
    return { text: pages.map(({ text }) => text).join(" "), pages };
  }

  #load(pageIndexes: readonly number[], loaded: () => void): void {
    const held = this.#deps.held();
    if (!held) return;
    this.#fork(
      held,
      Effect.forEach(
        pageIndexes,
        (pageIndex) =>
          Effect.promise(() => this.#text.load(held.lease.document, pageIndex)),
        { concurrency: 4 },
      ).pipe(Effect.map(loaded)),
    );
  }

  #fork(held: Held, flow: Effect.Effect<void>): void {
    forkIn(
      held.scope,
      reportFailure(flow, (error) =>
        this.#deps.host.report(error, { phase: "text-selection" }),
      ),
    );
  }
}
