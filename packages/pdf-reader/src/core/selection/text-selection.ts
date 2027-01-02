import type { PdfAnnotation } from "#/core/annotations/annotations.ts";
import type { Held } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { HoldUnit } from "#/core/persist/settings.ts";
import type { HandleEnd, Point } from "#/core/selection/overlay.ts";
import type { PageChars } from "#/core/selection/page-chars.ts";
import type { SentenceIssue } from "#/core/selection/sentence.ts";
import type { TextEnd, TextSpan } from "#/core/selection/span.ts";
import type {
  ContextTarget,
  SelectedText,
  TextSelectionState,
} from "#/core/types.ts";
import type { PageRegistry } from "#/core/viewer/pages.ts";
import type { PageView, ReaderViewer } from "#/core/viewer/viewer.ts";
import * as Effect from "effect/Effect";

import type { PageRange, StructuredChar } from "@zotlit/pdf-structure";
import {
  endWithBrackets,
  isVertical,
  isWordBreakingHyphen,
  joinPages,
  layerRange,
  nearestChar,
  offsetBeside,
  pageSentences,
  textRange,
  wordAt,
} from "@zotlit/pdf-structure";

import { isTextMarkup, pagePoint } from "#/core/annotations/annotations.ts";
import { forkIn, reportFailure } from "#/core/internal/scheduler.ts";
import { readHoldUnit } from "#/core/persist/settings.ts";
import { renderBar } from "#/core/selection/bar.tsx";
import { besideEnd, SelectionOverlay } from "#/core/selection/overlay.ts";
import { sentenceUnder } from "#/core/selection/sentence.ts";
import {
  acrossWords,
  compareEnds,
  contains,
  isEmpty,
  orderedEnds,
  rangeOnPage,
} from "#/core/selection/span.ts";
import { placeLink } from "#/core/subpath/quoted.ts";

const LONG_PRESS_MS = 500;
const TOUCH_SLOP = 10;
const MOUSE_SLOP = 3;
const WORD_REACH_PX = 24;
const SCROLL_EDGE = 48;
const SCROLL_SLOP = SCROLL_EDGE / 2;
const SCROLL_STEP = 14;

const ISSUE = {
  long: "pdf_reader_hold_long",
  formula: "pdf_reader_hold_formula",
  interrupted: "pdf_reader_hold_interrupted",
  table: "pdf_reader_hold_table",
  spacing: "pdf_reader_hold_spacing",
  unreadable: "pdf_reader_hold_unreadable",
  scan: "pdf_reader_hold_scan",
} as const satisfies Record<SentenceIssue, string>;

export const OWN_PRESS =
  "a, button, input, textarea, select, [data-zpr-part='annotation-popup']";

interface CharPlace {
  readonly pageIndex: number;
  readonly index: number;
}

type State =
  | { readonly kind: "idle" }
  | {
      readonly kind: "pressing";
      readonly press: PointerEvent;
      readonly unit: HoldUnit;
      readonly kept: TextSpan | null;
    }
  | {
      readonly kind: "dragging";
      readonly pointerId: number;
      readonly by: HoldUnit | "character" | "handle";
      readonly issue?: SentenceIssue | null;
      readonly origin: TextSpan;
      readonly span: TextSpan;
      readonly fromVertical: boolean;
      /** `span` cannot tell it: beside a line end, the offset is that of the next text. */
      readonly touched: CharPlace;
      readonly began: Point;
      readonly fingerToEnd: Point;
      readonly movedTo: Point | null;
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
    point: readonly [number, number],
  ): Promise<PdfAnnotation | null>;
  setSelected(selected: TextSelectionState): void;
  openContextMenu(event: MouseEvent): void;
  showMenu(target: ContextTarget, at: HTMLElement): void;
}

const pointOf = ({ clientX, clientY }: MouseEvent): Point => ({
  x: clientX,
  y: clientY,
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export class ReaderSelection implements Disposable {
  readonly #deps: TextSelectionDeps;
  readonly #overlay: SelectionOverlay;
  readonly #resize: ResizeObserver;
  readonly #window: Window & typeof globalThis;
  #state: State = { kind: "idle" };
  #timer = 0;
  #frame = 0;
  #previewFrame: number | null = null;
  #barHiders = 0;
  #scrollLeft = 0;
  #pressTaken = false;

  constructor(deps: TextSelectionDeps) {
    this.#deps = deps;
    const { scroller, viewerEl, viewer, pages, host } = deps;
    const systemEdge = host.systemEdge ?? 0;
    this.#window = scroller.ownerDocument.defaultView!;
    this.#overlay = new SelectionOverlay(scroller, viewerEl, {
      systemEdge,
      page: (pageIndex) => pages.page(pageIndex),
      chars: (pageIndex) => this.#text?.get(pageIndex) ?? null,
    });
    this.#resize = new this.#window.ResizeObserver(() => this.draw());
    this.#resize.observe(viewerEl);
    const { signal } = viewer;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => scroller.addEventListener(type, listener, { signal, passive: false });
    on("pointerdown", (event) => this.#down(event));
    on("touchmove", (event) => {
      if (this.#state.kind === "dragging" && event.cancelable)
        event.preventDefault();
    });
    if (systemEdge > 0)
      on("scroll", () => {
        if (scroller.scrollLeft === this.#scrollLeft) return;
        this.#scrollLeft = scroller.scrollLeft;
        this.draw();
      });
    // iOS can send the click of a long press to what the selection has opened
    // under the finger, such as the popup that makes a highlight.
    on("touchend", (event) => {
      if (this.#pressTaken && event.cancelable) event.preventDefault();
    });
    this.#followPointers(scroller.ownerDocument, signal);
  }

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

  get #text(): PageChars | undefined {
    return this.#deps.held()?.chars;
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

  get pressTaken(): boolean {
    return this.#pressTaken;
  }

  clear(): boolean {
    const had = this.#span !== null;
    this.#settle(null);
    return had;
  }

  endOn(pageIndex: number): void {
    const state = this.#state;
    const length = this.#text?.get(pageIndex)?.length;
    if (state.kind !== "selected" || length === undefined) return;
    const [first, last] = orderedEnds(state.span);
    if (last.pageIndex > pageIndex)
      this.#settle({
        ...state.span,
        anchor: first,
        head: {
          pageIndex,
          offset: rangeOnPage(state.span, pageIndex, length).to,
        },
      });
  }

  reset(): void {
    this.#settle(null);
  }

  endGesture(): void {
    if (this.#state.kind === "pressing" || this.#state.kind === "dragging")
      this.#settle(this.#span);
  }

  hideBar(): () => void {
    this.#barHiders++;
    this.draw();
    let taken = true;
    return () => {
      if (!taken) return;
      taken = false;
      this.#barHiders--;
      this.draw();
    };
  }

  takeContextMenu(event: MouseEvent): boolean {
    const state = this.#state;
    if (state.kind === "dragging") return true;
    if (state.kind !== "pressing" || state.press.pointerType === "mouse")
      return false;
    this.#longPressed(state.press, event);
    return true;
  }

  async menuTarget(): Promise<ContextTarget | null> {
    const span = this.#span;
    const held = this.#deps.held();
    if (!span || !held) return null;
    const selected = this.#selectedText(span);
    const [{ pageIndex }] = orderedEnds(span);
    const quoted = held.passages.anchorOf(this.#selectedRanges(span));
    const position = this.#deps.host.linksPosition
      ? await this.#indexedSelection(held, span)
      : null;
    return {
      kind: "text",
      text: selected.text,
      pageIndex,
      link: placeLink(pageIndex, quoted, position),
    };
  }

  async #indexedSelection(held: Held, span: TextSpan): Promise<string | null> {
    const [first, last] = orderedEnds(span);
    const { pageIndex } = first;
    const view = this.#deps.viewer.pageView(pageIndex);
    const chars = this.#text?.get(pageIndex);
    const mapped =
      view && chars && last.pageIndex === pageIndex
        ? await held.links.linkText(view, (layerText) =>
            layerRange(layerText, chars, {
              from: first.offset,
              to: last.offset,
            }),
          )
        : null;
    return mapped && `selection=${mapped.join(",")}`;
  }

  draw(): void {
    const state = this.#state;
    const span = this.#span;
    this.#overlay.draw(
      span,
      state.kind !== "dragging" ||
        state.by === "character" ||
        state.by === "handle",
    );
    const barFor =
      state.kind === "selected" && this.#barHiders === 0 ? state.span : null;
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
    this.#cancelPreview();
    this.#resize.disconnect();
    renderBar(this.#overlay.bar, this.#deps.host, null);
    this.#overlay[Symbol.dispose]();
  }

  #down(event: PointerEvent): void {
    // iOS can end a touch with no event.
    this.endGesture();
    this.#pressTaken = false;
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
    const mouse = event.pointerType === "mouse";
    if (!mouse)
      this.#timer = this.#window.setTimeout(
        () => this.#longPressed(event),
        LONG_PRESS_MS,
      );
    const unit = mouse ? "word" : readHoldUnit(this.#deps.host);
    this.#state = { kind: "pressing", press: event, kept: this.#span, unit };
    const pageIndex = view.id - 1;
    if (unit === "sentence") this.#prepare(pageIndex);
    else this.#load([pageIndex], () => {});
  }

  #prepare(pageIndex: number): void {
    const held = this.#deps.held();
    if (!held) return;
    const prepare = (at: number, chars: readonly StructuredChar[]) =>
      pageSentences(chars, held.chars.get(at - 1), held.chars.get(at + 1));
    for (const at of [pageIndex, pageIndex - 1, pageIndex + 1]) {
      if (at < 0 || at >= held.headless.proxy.numPages) continue;
      const loaded = held.chars.get(at);
      if (loaded) {
        prepare(at, loaded);
        continue;
      }
      this.#load([at], () => {
        const chars = held.chars.get(at);
        const state = this.#state;
        if (!chars || (state.kind !== "pressing" && state.kind !== "dragging"))
          return;
        prepare(at, chars);
        if (state.kind === "dragging" && state.by === "sentence")
          this.#replaceSentence(state.touched);
      });
    }
  }

  #sentence(touched: CharPlace) {
    const picked = sentenceUnder(
      touched.pageIndex,
      touched.index,
      (at) => this.#text?.get(at) ?? null,
    );
    if (picked.by === "none") return null;
    if (picked.by === "sentence") return { span: picked.span, issue: null };
    return { span: this.#wordOf(touched), issue: picked.reason };
  }

  #replaceSentence(touched: CharPlace): void {
    const next = this.#sentence(touched);
    if (next) this.#moveTo(next.span, next.issue);
  }

  #grab(event: PointerEvent, end: HandleEnd): void {
    const span = this.#span;
    const at = span && this.#overlay.caretMiddle(span, end);
    if (!at) return;
    const [first, last] = orderedEnds(span);
    const [anchor, head] = end === "start" ? [last, first] : [first, last];
    const from = this.#charBeside(anchor, end === "start" ? "end" : "start");
    const began = pointOf(event);
    this.#drag(
      {
        kind: "dragging",
        pointerId: event.pointerId,
        by: event.pointerType === "mouse" ? "character" : "handle",
        origin: { anchor, head: anchor },
        span: { ...span, anchor, head },
        fromVertical: this.#isVertical(from),
        touched: this.#charBeside(head, end),
        began,
        fingerToEnd: { x: at.x - began.x, y: at.y - began.y },
        movedTo: null,
      },
      "adjusting",
    );
  }

  #drag(
    state: State & { readonly kind: "dragging" },
    reported: "adjusting" | null = null,
  ): void {
    this.#window.clearTimeout(this.#timer);
    // First: null makes the shell clear the selection, which would end this drag.
    this.#deps.setSelected(reported);
    this.#state = state;
    this.#pressTaken = true;
    this.draw();
  }

  #longPressed(press: PointerEvent, menu?: MouseEvent): void {
    this.#window.clearTimeout(this.#timer);
    const point = pointOf(press);
    const view = this.#pageUnder(point);
    const held = this.#deps.held();
    if (!view || !held) return;
    const pageIndex = view.id - 1;
    const flow = Effect.gen({ self: this }, function* () {
      yield* Effect.promise(() => held.chars.load(pageIndex));
      const pdf = pagePoint(view, point.x, point.y);
      const annotation = yield* Effect.promise(() =>
        this.#deps.annotationAt(view, pdf),
      );
      const state = this.#state;
      if (state.kind !== "pressing" || state.press !== press) return;
      this.#pressTaken = true;
      const touched =
        (annotation && !isTextMarkup(annotation)) || press.defaultPrevented
          ? null
          : this.#charNear(view, pdf, WORD_REACH_PX);
      if (
        !touched ||
        (state.kept && contains(state.kept, this.#wordOf(touched)))
      ) {
        this.#settle(state.kept);
        if (menu) this.#deps.openContextMenu(menu);
        return;
      }
      const picked = state.unit === "sentence" ? this.#sentence(touched) : null;
      const span = picked?.span ?? this.#wordOf(touched);
      this.#drag({
        kind: "dragging",
        pointerId: press.pointerId,
        by: state.unit,
        issue: picked?.issue ?? null,
        origin: span,
        span,
        fromVertical: this.#isVertical(touched),
        touched,
        began: point,
        fingerToEnd: { x: 0, y: 0 },
        movedTo: null,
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
        this.endGesture();
        return;
      }
      const pressed = pointOf(press);
      const view = this.#pageUnder(pressed);
      if (!view) return;
      const pdf = pagePoint(view, pressed.x, pressed.y);
      const touched = this.#charNear(view, pdf);
      if (!touched) return;
      const end = this.#endBeside(touched, pdf);
      const origin = { anchor: end, head: end };
      this.#drag({
        kind: "dragging",
        pointerId: event.pointerId,
        by: "character",
        origin,
        span: origin,
        fromVertical: this.#isVertical(touched),
        touched,
        began: pressed,
        fingerToEnd: { x: 0, y: 0 },
        movedTo: point,
      });
      this.#extend();
      return;
    }
    if (state.kind !== "dragging" || state.pointerId !== event.pointerId)
      return;
    if (
      (state.by === "word" || state.by === "sentence") &&
      !state.movedTo &&
      distance(point, state.began) <=
        (state.by === "sentence" ? MOUSE_SLOP : TOUCH_SLOP)
    )
      return;
    this.#state = { ...state, movedTo: point };
    if (state.by === "sentence" || state.by === "handle") {
      if (this.#previewFrame !== null) return;
      this.#window.cancelAnimationFrame(this.#frame);
      this.#previewFrame = this.#window.requestAnimationFrame(() => {
        this.#previewFrame = null;
        this.#extend();
        this.#scrollAtEdge();
      });
      return;
    }
    this.#extend();
    this.#scrollAtEdge();
  }

  #up(event: PointerEvent): void {
    const state = this.#state;
    if (state.kind === "pressing" && state.press.pointerId === event.pointerId)
      this.#settle(null);
    if (state.kind === "dragging" && state.pointerId === event.pointerId) {
      if (this.#previewFrame !== null) this.#extend();
      this.endGesture();
    }
  }

  #cancel(event: PointerEvent): void {
    const state = this.#state;
    const pointerId =
      state.kind === "pressing"
        ? state.press.pointerId
        : state.kind === "dragging"
          ? state.pointerId
          : null;
    if (pointerId === event.pointerId) this.endGesture();
  }

  #settle(span: TextSpan | null): void {
    const before = this.#state;
    this.#window.clearTimeout(this.#timer);
    this.#window.cancelAnimationFrame(this.#frame);
    this.#cancelPreview();
    this.#state =
      span && !isEmpty(span) ? { kind: "selected", span } : { kind: "idle" };
    this.#overlay.hideLoupe();
    if (before.kind === "idle" && this.#state.kind === "idle") return;
    this.draw();
    if (before.kind === "pressing" && before.kept === span) return;
    if (
      this.#state.kind === "selected" &&
      before.kind === "dragging" &&
      before.issue
    ) {
      const { host } = this.#deps;
      host.notify?.(host.t(ISSUE[before.issue]));
    }
    this.#deps.setSelected(
      this.#state.kind === "selected" ? this.#selectedText(span!) : null,
    );
  }

  #cancelPreview(): void {
    if (this.#previewFrame === null) return;
    this.#window.cancelAnimationFrame(this.#previewFrame);
    this.#previewFrame = null;
  }

  #extend(): void {
    const state = this.#state;
    if (state.kind !== "dragging" || !state.movedTo) return;
    const point = {
      x: state.movedTo.x + state.fingerToEnd.x,
      y: state.movedTo.y + state.fingerToEnd.y,
    };
    const view = this.#pageUnder(point);
    if (!view) return;
    this.#overlay.magnify(view, point);
    const pageIndex = view.id - 1;
    const { anchor } = state.origin;
    const pdf = pagePoint(view, point.x, point.y);
    if (state.by === "sentence") {
      if (!this.#text?.get(pageIndex)) {
        this.#load([pageIndex], () => this.#extend());
        return;
      }
      const touched = this.#charNear(view, pdf, 0);
      if (!touched) return;
      this.#state = { ...state, touched };
      if (state.touched.pageIndex !== pageIndex) this.#prepare(pageIndex);
      if (
        !contains(state.span, {
          anchor: { pageIndex, offset: touched.index },
          head: { pageIndex, offset: touched.index + 1 },
        })
      )
        this.#replaceSentence(touched);
      return;
    }
    const missing: number[] = [];
    for (
      let index = Math.min(anchor.pageIndex, pageIndex);
      index <= Math.max(anchor.pageIndex, pageIndex);
      index++
    )
      if (!this.#text?.get(index)) missing.push(index);
    if (missing.length > 0) {
      this.#load(missing, () => this.#extend());
      return;
    }
    const touched = this.#charNear(view, pdf);
    if (!touched) return;
    this.#state = { ...state, touched };
    if (state.by === "word") {
      this.#moveTo(
        this.#withBrackets(acrossWords(state.origin, this.#wordOf(touched))),
      );
      return;
    }
    let head = this.#endBeside(touched, pdf);
    if (state.by === "handle") {
      const word = this.#wordOf(touched);
      if (
        touched.index >= word.anchor.offset &&
        touched.index < word.head.offset
      )
        head = compareEnds(word.anchor, anchor) < 0 ? word.anchor : word.head;
    }
    if (compareEnds(anchor, head) !== 0)
      this.#moveTo({ ...state.span, anchor, head });
  }

  #moveTo(span: TextSpan, issue: SentenceIssue | null = null): void {
    const state = this.#state;
    if (state.kind !== "dragging") return;
    if (
      (state.issue ?? null) === issue &&
      compareEnds(state.span.anchor, span.anchor) === 0 &&
      compareEnds(state.span.head, span.head) === 0
    )
      return;
    this.#state = { ...state, span, issue };
    this.draw();
  }

  #scrollAtEdge(): void {
    this.#window.cancelAnimationFrame(this.#frame);
    const state = this.#state;
    if (state.kind !== "dragging" || !state.movedTo) return;
    const { scroller } = this.#deps;
    const { top, bottom } = scroller.getBoundingClientRect();
    const { y } = state.movedTo;
    const began = state.began.y;
    const roomBelow = this.#window.innerHeight - began;
    const slopDown = Math.min(SCROLL_SLOP, roomBelow / 2);
    const depth =
      y > began
        ? Math.max(0, y - Math.max(bottom - SCROLL_EDGE, began + slopDown))
        : Math.min(0, y - Math.min(top + SCROLL_EDGE, began - SCROLL_SLOP));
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

  #charNear(
    view: PageView,
    [x, y]: readonly [number, number],
    reach = Number.POSITIVE_INFINITY,
  ): CharPlace | null {
    const state = this.#state;
    const pageIndex = view.id - 1;
    const columns = this.#text?.columns(pageIndex);
    if (!columns) return null;
    const near = nearestChar(
      columns,
      { x, y },
      state.kind === "dragging"
        ? {
            vertical:
              state.origin.anchor.pageIndex === pageIndex
                ? state.fromVertical
                : (this.#text?.mostlyVertical(pageIndex) ?? false),
            ...(state.touched.pageIndex === pageIndex && {
              touched: state.touched.index,
            }),
          }
        : undefined,
    );
    return near && near.pdfDistance * view.viewport.scale <= reach
      ? { pageIndex, index: near.index }
      : null;
  }

  #charBeside(at: TextEnd, end: HandleEnd): CharPlace {
    const { pageIndex } = at;
    return {
      pageIndex,
      index: besideEnd(this.#text!.get(pageIndex)!, at, end).index,
    };
  }

  #isVertical({ pageIndex, index }: CharPlace): boolean {
    // `endOn` can put an end on a page with no characters.
    const char = this.#text?.get(pageIndex)?.[index];
    return char !== undefined && isVertical(char);
  }

  #endBeside(
    { pageIndex, index }: CharPlace,
    [x, y]: readonly [number, number],
  ): TextEnd {
    return {
      pageIndex,
      offset: offsetBeside(this.#text!.get(pageIndex)!, index, { x, y }),
    };
  }

  #wordOf({ pageIndex, index }: CharPlace): TextSpan {
    const { from, to } = wordAt(
      this.#text!.get(pageIndex)!,
      index,
      this.#deps.host.hanCutter?.(),
    );
    return {
      anchor: { pageIndex, offset: from },
      head: { pageIndex, offset: to },
    };
  }

  #withBrackets(span: TextSpan): TextSpan {
    const [, last] = orderedEnds(span);
    const { pageIndex } = last;
    const chars = this.#text!.get(pageIndex)!;
    const range = rangeOnPage(span, pageIndex, chars.length);
    const end = { pageIndex, offset: endWithBrackets(chars, range) };
    return last === span.head
      ? { ...span, head: end }
      : { ...span, anchor: end };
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

  #selectedRanges(span: TextSpan): PageRange[] {
    const [first, last] = orderedEnds(span);
    const ranges: PageRange[] = [];
    for (
      let pageIndex = first.pageIndex;
      pageIndex <= last.pageIndex;
      pageIndex++
    ) {
      const chars = this.#text?.get(pageIndex);
      if (chars)
        ranges.push({
          pageIndex,
          chars,
          ...rangeOnPage(span, pageIndex, chars.length),
        });
    }
    return ranges;
  }

  #selectedText(span: TextSpan): SelectedText {
    const pages = this.#selectedRanges(span)
      .map(({ pageIndex, chars, from, to }) => {
        const last = chars[to - 1];
        return {
          pageIndex,
          ...textRange(chars, from, to),
          ...(last?.ignorable === true &&
            isWordBreakingHyphen(last.c) && { continuesWord: true }),
        };
      })
      .filter(({ rects }) => rects.length > 0);
    return { text: joinPages(pages), pages };
  }

  #load(pageIndexes: readonly number[], loaded: () => void): void {
    const held = this.#deps.held();
    if (!held) return;
    this.#fork(
      held,
      Effect.forEach(
        pageIndexes,
        (pageIndex) => Effect.promise(() => held.chars.load(pageIndex)),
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
