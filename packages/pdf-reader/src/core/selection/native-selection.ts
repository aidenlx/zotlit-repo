import type { Held } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { ChosenState, SelectionFeeder } from "#/core/selection/model.ts";
import type { TextPage } from "#/core/selection/native-range.ts";
import type { TextSpan } from "#/core/selection/span.ts";
import type { PageRegistry } from "#/core/viewer/pages.ts";
import * as Effect from "effect/Effect";

import type {
  PagePoint,
  Placement,
  PointerMode,
  PointerSelection,
  TextLayerSelection,
} from "@zotlit/pdf-structure";
import { pageSentences, placeText, visibleRange } from "@zotlit/pdf-structure";

import { forkIn, reportFailure } from "#/core/internal/scheduler.ts";
import { cleanText } from "#/core/menus/menus.ts";
import {
  pageAndNeighbors,
  placedWords,
  rangesOf,
  unplacedWords,
} from "#/core/selection/model.ts";
import {
  largestEdgeGap,
  edgeGlyphCentre,
  layersOf,
  pdfPointIn,
  rangeShowing,
  SHOWN_TOLERANCE_PDF,
} from "#/core/selection/native-range.ts";

const REST_MS = 250;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Press {
  readonly client: Point;
  readonly at: PagePoint | null;
  readonly mode: PointerMode;
  readonly extend: boolean;
}

interface Read {
  readonly range: Range;
  readonly text: string;
  readonly layers: readonly TextLayerSelection[];
  readonly backward: boolean;
}

type Ends = Pick<
  Selection,
  "anchorNode" | "anchorOffset" | "focusNode" | "focusOffset"
>;

interface NativeSelectionDeps {
  readonly host: ReaderHost;
  readonly pages: PageRegistry;
  readonly scroller: HTMLElement;
  held(): Held | null;
  setChosen(chosen: ChosenState): void;
}

const endsOf = ({
  anchorNode,
  anchorOffset,
  focusNode,
  focusOffset,
}: Ends): Ends => ({ anchorNode, anchorOffset, focusNode, focusOffset });

const hasEnds = (selection: Selection, ends: Ends) =>
  selection.anchorNode === ends.anchorNode &&
  selection.anchorOffset === ends.anchorOffset &&
  selection.focusNode === ends.focusNode &&
  selection.focusOffset === ends.focusOffset;

const modeOf = (clicks: number): PointerMode =>
  clicks === 2 ? "words" : clicks >= 3 ? "lines" : "chars";

export class NativeSelection implements SelectionFeeder {
  readonly #deps: NativeSelectionDeps;
  #listeners: AbortController | null = null;
  #press: Press | null = null;
  #stopResting = () => {};
  #reading = 0;
  #told: "nothing" | "adjusting" | "chosen" = "nothing";
  #read: Ends | null = null;

  constructor(deps: NativeSelectionDeps) {
    this.#deps = deps;
    this.connect();
  }

  connect(): void {
    this.#listeners?.abort();
    this.#listeners = new AbortController();
    const { ownerDocument } = this.#deps.scroller;
    const options = { capture: true, signal: this.#listeners.signal };
    ownerDocument.addEventListener(
      "pointerdown",
      (event) => this.#pressed(event),
      options,
    );
    // Chromium tells the count of the clicks here and not on `pointerdown`.
    ownerDocument.addEventListener(
      "mousedown",
      ({ detail }) => {
        if (this.#press && !this.#press.extend)
          this.#press = { ...this.#press, mode: modeOf(detail) };
      },
      options,
    );
    ownerDocument.addEventListener(
      "pointerup",
      (event) => this.#released(event),
      options,
    );
    // A long touch that selects can end in `pointercancel`.
    ownerDocument.addEventListener(
      "pointercancel",
      () => {
        this.#press = null;
        this.#restLater();
      },
      options,
    );
    ownerDocument.addEventListener(
      "selectionchange",
      () => this.#changed(),
      options,
    );
  }

  choose(span: TextSpan): void {
    const held = this.#deps.held();
    const pages = this.#pages;
    const visible =
      held &&
      visibleRange(
        rangesOf(span, (at) => held.chars.get(at)),
        pages.map(({ pageIndex, textLayer }) => ({
          pageIndex,
          layerText: textLayer?.textContent ?? "",
        })),
      );
    const range = visible && rangeShowing(visible, pages);
    if (!held || !range) return;
    this.#reading++;
    this.#show(range, false);
    this.#place(held, span);
  }

  choosePage(pageIndex: number): void {
    const { scroller, pages } = this.#deps;
    const layer = pages.page(pageIndex)?.textLayer;
    if (!layer) return;
    scroller.ownerDocument.getSelection()?.selectAllChildren(layer);
    this.#stopResting();
    this.#readNow(null, null);
  }

  clear(): boolean {
    const selection = this.#selection;
    const had = selection !== null;
    selection?.removeAllRanges();
    this.#tellNothing();
    return had;
  }

  settle(): void {
    if (this.#press) return;
    this.#stopResting();
    this.#readNow(null, null);
  }

  [Symbol.dispose](): void {
    this.#reading++;
    this.#stopResting();
    this.#listeners?.abort();
  }

  get #pages(): readonly TextPage[] {
    return this.#deps.pages.rendered();
  }

  get #selection(): Selection | null {
    const { scroller } = this.#deps;
    const selection = scroller.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
      return null;
    const range = selection.getRangeAt(0);
    return scroller.contains(range.commonAncestorContainer) &&
      this.#pages.some(
        ({ textLayer }) => textLayer && range.intersectsNode(textLayer),
      )
      ? selection
      : null;
  }

  #pressed(event: PointerEvent): void {
    this.#stopResting();
    this.#press = null;
    const { scroller } = this.#deps;
    if (event.button !== 0 || !scroller.contains(event.target as Node)) return;
    const { clientX: x, clientY: y } = event;
    const page = this.#pageUnder({ x, y });
    this.#press = {
      client: { x, y },
      at: page && pdfPointIn(page, x, y),
      mode: "chars",
      extend: event.shiftKey,
    };
    const held = this.#deps.held();
    if (held && page)
      this.#load(held, pageAndNeighbors(page.pageIndex, held), () => {
        const [before, chars, after] = [-1, 0, 1].map((by) =>
          held.chars.get(page.pageIndex + by),
        );
        if (chars) pageSentences(chars, before, after);
      });
  }

  #released(event: PointerEvent): void {
    const press = this.#press;
    this.#press = null;
    if (!press) return;
    this.#stopResting();
    this.#readNow(press, { x: event.clientX, y: event.clientY });
  }

  #changed(): void {
    const selection = this.#selection;
    if (selection && this.#read && hasEnds(selection, this.#read)) return;
    this.#stopResting();
    if (!selection) {
      this.#tellNothing();
      return;
    }
    this.#reading++;
    this.#read = null;
    if (this.#told !== "adjusting") {
      this.#told = "adjusting";
      this.#deps.setChosen("adjusting");
    }
    this.#restLater();
  }

  #restLater(): void {
    if (this.#press || this.#read || !this.#selection) return;
    this.#stopResting();
    const window = this.#deps.scroller.ownerDocument.defaultView!;
    const resting = window.setTimeout(() => this.#readNow(null, null), REST_MS);
    this.#stopResting = () => window.clearTimeout(resting);
  }

  #tellNothing(): void {
    this.#reading++;
    this.#read = null;
    if (this.#told === "nothing") return;
    this.#told = "nothing";
    this.#deps.setChosen(null);
  }

  #readNow(press: Press | null, release: Point | null): void {
    const held = this.#deps.held();
    const read = this.#readRange();
    if (!held || !read) {
      this.#tellNothing();
      return;
    }
    const selection = this.#selection!;
    if (this.#read && hasEnds(selection, this.#read)) return;
    this.#read = endsOf(selection);
    const reading = ++this.#reading;
    const pointer = this.#pointerOf(read, press, release);
    const onPages = [
      ...read.layers.map(({ pageIndex }) => pageIndex),
      ...(pointer ? [pointer.anchor.pageIndex, pointer.head.pageIndex] : []),
    ];
    const first = Math.min(...onPages);
    const wanted = Array.from(
      { length: Math.max(...onPages) - first + 1 },
      (_, at) => first + at,
    );
    this.#load(held, wanted, () => {
      if (reading === this.#reading)
        this.#land(held, read, { wanted, pointer });
    });
  }

  #land(
    held: Held,
    read: Read,
    {
      wanted,
      pointer,
    }: {
      readonly wanted: readonly number[];
      readonly pointer: PointerSelection | undefined;
    },
  ): void {
    const placement = placeText(
      { text: read.text, pages: read.layers, ...(pointer && { pointer }) },
      new Map(wanted.map((at) => [at, held.chars.get(at) ?? []])),
    );
    const shown = placement && this.#shown(placement, read.range);
    if (!placement || !shown) {
      this.#told = "chosen";
      this.#deps.setChosen(unplacedWords(cleanText(read.text)));
      return;
    }
    if (shown !== read.range) this.#show(shown, read.backward);
    const first = placement.ranges[0]!;
    const last = placement.ranges.at(-1)!;
    this.#place(held, {
      anchor: { pageIndex: first.pageIndex, offset: first.from },
      head: { pageIndex: last.pageIndex, offset: last.to },
    });
  }

  /** A text layer of PDF.js can repeat or reorder glyphs, so it can show the placed words elsewhere. */
  #shown({ ranges, via, visible }: Placement, made: Range): Range | null {
    if (via === "text") return made;
    const pages = this.#pages;
    const moved = visible && rangeShowing(visible, pages);
    const [nearest] = [made, ...(moved ? [moved] : [])]
      .map((range) => ({
        range,
        distance: largestEdgeGap(range, ranges, pages),
      }))
      .toSorted((a, b) => a.distance - b.distance);
    return nearest && nearest.distance <= SHOWN_TOLERANCE_PDF
      ? nearest.range
      : null;
  }

  #place({ chars }: Held, span: TextSpan): void {
    this.#told = "chosen";
    this.#deps.setChosen(placedWords(span, (at) => chars.get(at)));
  }

  #show(range: Range, backward: boolean): void {
    const selection = this.#deps.scroller.ownerDocument.getSelection();
    if (!selection) return;
    const start = [range.startContainer, range.startOffset] as const;
    const end = [range.endContainer, range.endOffset] as const;
    if (backward) selection.setBaseAndExtent(...end, ...start);
    else selection.setBaseAndExtent(...start, ...end);
    this.#read = endsOf(selection);
  }

  #readRange(): Read | null {
    const selection = this.#selection;
    const text = selection?.toString() ?? "";
    if (!selection || !/\S/u.test(text)) return null;
    const range = selection.getRangeAt(0);
    const layers = layersOf(range, this.#pages);
    if (layers.length === 0) return null;
    return {
      range,
      text,
      layers,
      backward:
        selection.anchorNode !== range.startContainer ||
        selection.anchorOffset !== range.startOffset,
    };
  }

  #pointerOf(
    { range, layers, backward }: Read,
    press: Press | null,
    release: Point | null,
  ): PointerSelection | undefined {
    const pageOf = (pageIndex: number | undefined) =>
      this.#pages.find((page) => page.pageIndex === pageIndex);
    const first = pageOf(layers[0]?.pageIndex);
    const last = pageOf(layers.at(-1)?.pageIndex);
    const start = first && edgeGlyphCentre(range, first, "start");
    const end = last && edgeGlyphCentre(range, last, "end");
    const [anchorEdge, headEdge] = backward ? [end, start] : [start, end];
    const madeNoSpan =
      press?.mode === "chars" &&
      !press.extend &&
      release !== null &&
      Math.hypot(release.x - press.client.x, release.y - press.client.y) < 1;
    const moved = madeNoSpan ? null : press;
    const releasedOn = moved && release ? this.#pageUnder(release) : null;
    const anchor = (moved?.extend ? null : moved?.at) ?? anchorEdge;
    const head =
      (releasedOn && release
        ? pdfPointIn(releasedOn, release.x, release.y)
        : null) ?? headEdge;
    return anchor && head
      ? { anchor, head, mode: moved?.mode ?? "chars" }
      : undefined;
  }

  #pageUnder({ x, y }: Point): TextPage | null {
    return (
      this.#pages.find(({ div }) => {
        const { left, top, right, bottom } = div.getBoundingClientRect();
        return x >= left && x <= right && y >= top && y <= bottom;
      }) ?? null
    );
  }

  #load(held: Held, pages: readonly number[], loaded: () => void): void {
    const { chars } = held;
    if (pages.every((at) => chars.get(at))) {
      loaded();
      return;
    }
    forkIn(
      held.scope,
      reportFailure(
        Effect.forEach(pages, (at) => Effect.promise(() => chars.load(at)), {
          concurrency: 4,
          discard: true,
        }),
        (error) => this.#deps.host.report(error, { phase: "text-selection" }),
      ).pipe(Effect.map(() => loaded())),
    );
  }
}
