// @vitest-environment happy-dom

import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { TextPosition } from "#obsidian/annotation-repository/write.ts";
import { EditorView } from "@codemirror/view";
import { it as effectIt } from "@effect/vitest";
import type { Duration } from "effect";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notice.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { PdfTextStructure } from "@zotlit/pdf-structure";
import type {
  PdfPageSource,
  Placement,
  SelectionEnd,
  SelectedText,
  TextSelection,
} from "@zotlit/pdf-structure";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type {
  ReaderTextSelection,
  TextSelectionState,
} from "@zotlit/reader-api";
import { stringMatching } from "@zotlit/shared/__fixtures__/matchers";

import { POPUP_ROOM, saveShortcutHint } from "./creation.ts";
import type { PopupAnchor } from "./mark-popup.tsx";
import { topAroundText } from "./mark-popup.tsx";
import { current, update } from "./reader-surface-model.ts";
import {
  arm,
  ingestCapability,
  selectGroup,
  selectMark,
  selectTextDraft,
} from "./reader-surface-state.ts";
import type { OverlayPageView } from "./render.ts";
import { SHOWN_TOLERANCE } from "./selection-capture.ts";
import type { ToolColorStore } from "./tools.ts";

import {
  scopedStack,
  useFakeTimers,
  writable,
} from "#__fixtures__/annotation-repository.ts";
import { deviceDisk } from "#__fixtures__/device-disk.ts";
import { onlineRepository } from "#__fixtures__/online-annotations.ts";
import {
  annotation,
  finger,
  pageView,
  READER_NOW as NOW,
  readerOverZotero,
  readerSurfaces,
  toolColors,
  viewport,
} from "#__fixtures__/pdf-annotation-editor.ts";
import {
  blockedReason,
  MAX_POSITION_LENGTH,
  writePosition,
} from "#obsidian/annotation-repository/write.ts";

const QUOTE = [
  [67.011, 612.638, 211.485, 620.77],
  [58.054, 601.98, 211.489, 610.112],
] as const;

const SCALE = 1.5;
const PAGE_HEIGHT = 792;
const PAGE_WIDTH = 612;
const PAGE_BOX = {
  left: 0,
  top: 0,
  right: PAGE_WIDTH * SCALE,
  bottom: PAGE_HEIGHT * SCALE,
  width: PAGE_WIDTH * SCALE,
  height: PAGE_HEIGHT * SCALE,
};

function domRect(
  box: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
): DOMRect {
  return {
    ...box,
    x: box.left,
    y: box.top,
    width: box.right - box.left,
    height: box.bottom - box.top,
    toJSON() {
      return this;
    },
  };
}

function selectionOf(members: Partial<Selection>): Selection {
  return stubService<Selection>("Selection", members);
}

function liveSelection(initial: Range | null): Selection {
  let range = initial;
  let backward = false;
  const ends = () =>
    range &&
    (backward
      ? ([
          range.endContainer,
          range.endOffset,
          range.startContainer,
          range.startOffset,
        ] as const)
      : ([
          range.startContainer,
          range.startOffset,
          range.endContainer,
          range.endOffset,
        ] as const));
  const selection = selectionOf({
    get rangeCount() {
      return range ? 1 : 0;
    },
    get isCollapsed() {
      return !range || range.collapsed;
    },
    get anchorNode() {
      return ends()?.[0] ?? null;
    },
    get anchorOffset() {
      return ends()?.[1] ?? 0;
    },
    get focusNode() {
      return ends()?.[2] ?? null;
    },
    get focusOffset() {
      return ends()?.[3] ?? 0;
    },
    getRangeAt: () => range!,
    removeAllRanges: () => {
      range = null;
    },
    addRange: (next: Range) => {
      range = next;
      backward = false;
    },
    setBaseAndExtent: (
      ...[anchorNode, anchorOffset, focusNode, focusOffset]: [
        Node,
        number,
        Node,
        number,
      ]
    ) => {
      const next = document.createRange();
      next.setStart(anchorNode, anchorOffset);
      backward = next.comparePoint(focusNode, focusOffset) < 0;
      if (backward) next.setStart(focusNode, focusOffset);
      next.setEnd(
        backward ? anchorNode : focusNode,
        backward ? anchorOffset : focusOffset,
      );
      range = next;
    },
    toString: () => range?.toString() ?? "",
  });
  vi.spyOn(window, "getSelection").mockReturnValue(selection);
  return selection;
}

function clientBox([x1, y1, x2, y2]: readonly number[]) {
  return {
    left: x1! * SCALE,
    top: (PAGE_HEIGHT - y2!) * SCALE,
    right: x2! * SCALE,
    bottom: (PAGE_HEIGHT - y1!) * SCALE,
  };
}

function boxes(rects: readonly (readonly number[])[] = QUOTE) {
  return rects.map((rect) => clientBox(rect));
}

interface Gesture {
  press?: PointerEventInit;
  /** The click count of the press, which only its `mousedown` carries. */
  clicks?: number;
  release?: PointerEventInit;
  /** The client rectangles of each range, where they differ by its text. */
  rectsOf?: (text: string) => readonly (readonly number[])[] | null;
}

/** Where the word "visualization" sits, apart from the quote's rectangles. */
const WORD = [150, 700, 200, 710] as const;

const wordRects = (text: string) => (text === "visualization" ? [WORD] : null);

function commentView(popup: HTMLElement): EditorView | null {
  const dom = popup.querySelector<HTMLElement>(".cm-editor");
  return dom && EditorView.findFromDOM(dom);
}

const noticeTexts = (notices: readonly { messages: NoticeMessage[] }[]) =>
  notices.map(({ messages }) => noticeText(messages[0]!));

/** A selection end as a point rounded to a thousandth of a PDF unit. */
function pointOf(end: SelectionEnd | undefined) {
  if (!end || !("x" in end)) return end;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { pageIndex: end.pageIndex, x: round(end.x), y: round(end.y) };
}

async function reader(
  options: {
    capability?: EditingCapability;
    selected?: SelectedText | null;
    placement?: Partial<Omit<Placement, "selected">>;
    unreadable?: boolean;
    noDocument?: boolean;
    currentPage?: () => number | null;
    pagesEl?: () => HTMLElement | null;
    readerSelection?: ReaderTextSelection;
    nextPageTop?: number;
    annotations?: AnnotationRepository["Service"];
  } = {},
) {
  const stack = new AsyncDisposableStack();
  const containerEl = document.body.createDiv();
  stack.defer(() => containerEl.remove());
  containerEl.getBoundingClientRect = () => PAGE_BOX as never;
  const pageEl = containerEl.createDiv();
  const textLayer = pageEl.createDiv({
    cls: "textLayer",
    text: "Scientific visualization",
  });
  pageEl.getBoundingClientRect = () => PAGE_BOX as never;

  let closed = false;
  const sorted: unknown[] = [];
  const selections: TextSelection[] = [];
  const structure = {
    placeText: vi.fn(async (selection: TextSelection) => {
      selections.push(selection);
      if (options.unreadable) throw new Error("The PDF worker stopped");
      const selected =
        options.selected === undefined
          ? {
              pageIndex: 0,
              rects: QUOTE.map((rect) => [...rect] as const),
              text: "Scientific visualization",
            }
          : options.selected;
      return (
        selected && {
          selected,
          via: "text",
          trimmed: false,
          visible: null,
          ...options.placement,
        }
      );
    }),
    sortIndex: vi.fn(async (position: unknown) => {
      sorted.push(position);
      return "00000|000434|00180";
    }),
    pageLabel: vi.fn(async () => "1"),
    page: vi.fn(async () => ({})),
    pageLabels: vi.fn(async () => ["1"]),
  };
  const viewOf = (div: HTMLElement) =>
    stubService<OverlayPageView>("OverlayPageView", {
      div,
      viewport: viewport({ scale: SCALE }),
    });
  const nextPageEl = containerEl.createDiv();
  const { nextPageTop } = options;
  nextPageEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ ...PAGE_BOX, x: 0, y: nextPageTop });
  const reader = await readerOverZotero(stack, {
    containerEl,
    page: viewOf(pageEl),
    ...(nextPageTop !== undefined && { nextPage: viewOf(nextPageEl) }),
    records: [
      annotation("PUPR5FG5", "highlight", {
        pageIndex: 0,
        rects: [[265.833, 611.202, 374.503, 620.019]],
      }),
    ],
    capability: options.capability,
    structure: () =>
      options.noDocument || closed ? null : (structure as never),
    ...(options.currentPage && { currentPage: options.currentPage }),
    ...(options.pagesEl && { pagesEl: options.pagesEl }),
    readerSelection: options.readerSelection,
    annotations: options.annotations,
  });
  useFakeTimers();
  const { app, creation, surface, revealed, disk, notices } = reader;

  return {
    app,
    service: reader.service,
    zotero: reader.zotero,
    commentClosed: reader.commentClosed,
    adjustRepositoryClock: (duration: Duration.Input) =>
      reader.adjustRepositoryClock(duration),
    creation,
    surface,
    focusReader: reader.focusReader,
    reportCreateFailure: reader.reportCreateFailure,
    settled: () => reader.settled(),
    sync: () => reader.sync(),
    close() {
      closed = true;
      reader[Symbol.dispose]();
    },
    containerEl,
    pageEl,
    textLayer,
    disk,
    notices,
    get drafts() {
      return reader.newMarks.firstSaves;
    },
    get stored() {
      return reader.newMarks.stored;
    },
    sorted,
    selections,
    revealed,
    revealedWith: reader.revealedWith,
    structure,
    slot: document.body.createDiv(),
    async selectText(rects = boxes(), gesture: Gesture = {}) {
      this.startSelecting(rects, gesture);
      await reader.settled();
    },
    startSelecting(
      rects = boxes(),
      { press, clicks = 1, release, rectsOf }: Gesture = {},
    ) {
      this.holdSelection(rects);
      if (rectsOf)
        vi.spyOn(Range.prototype, "getClientRects").mockImplementation(
          function (this: Range) {
            const own = rectsOf(this.toString());
            return (own ? boxes(own) : rects) as never;
          },
        );
      // Chromium sends a press as `pointerdown` with no click count, then
      // `mousedown` with it.
      const down = { clientX: 100, clientY: 100, ...press };
      creation.press(new PointerEvent("pointerdown", { ...down, detail: 0 }));
      creation.clicked(
        new MouseEvent("mousedown", { ...down, detail: clicks }),
      );
      creation.settle(release && new PointerEvent("pointerup", release));
    },
    holdSelection(rects = boxes(), node: Node = textLayer) {
      const range = document.createRange();
      range.selectNodeContents(node);
      vi.spyOn(Range.prototype, "getClientRects").mockReturnValue(
        rects as never,
      );
      return liveSelection(range);
    },
    liveSelection,
    pressEmpty() {
      vi.spyOn(window, "getSelection").mockReturnValue(
        selectionOf({
          rangeCount: 0,
          isCollapsed: true,
          getRangeAt: () => document.createRange(),
          removeAllRanges: () => undefined,
        }),
      );
      creation.press(
        new PointerEvent("pointerdown", { clientX: 100, clientY: 100 }),
      );
    },
    press(key: string, target: EventTarget = containerEl) {
      return reader.key({ key }, target);
    },
    key(init: KeyboardEventInit) {
      return reader.key(init);
    },
    popup() {
      return document.querySelector<HTMLElement>(".zt-pdf-mark-popup");
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

function readerSelection() {
  let selected: TextSelectionState = null;
  let hiding = 0;
  const listeners = new Set<Parameters<ReaderTextSelection["subscribe"]>[0]>();
  const select = (next: TextSelectionState) => {
    const previous = selected;
    selected = next;
    for (const listener of listeners) listener(next, previous);
  };
  return {
    get: () => selected,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => select(null),
    endOn: (pageIndex) => {
      if (selected === null || selected === "adjusting") return;
      const pages = selected.pages.filter(
        (page) => page.pageIndex <= pageIndex,
      );
      select({ text: pages.map(({ text }) => text).join(" "), pages });
    },
    hideBar: () => {
      hiding++;
      return () => hiding--;
    },
    select,
    get barHidden() {
      return hiding > 0;
    },
  } satisfies ReaderTextSelection & Record<string, unknown>;
}

const onPage = (pageIndex: number, text: string) => ({
  pageIndex,
  rects: QUOTE.map((rect) => [...rect] as const),
  text,
});

beforeEach(() => {
  setMockPlatform({ isMacOS: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetMockPlatform();
  document.body.empty();
});

it.each([
  { isMobile: true, shown: false },
  { isMobile: false, shown: true },
])(
  "tells the key that saves a comment: $shown, on a phone or a tablet: $isMobile",
  ({ isMobile, shown }) => {
    expect(saveShortcutHint({ isMobile, isMacOS: false }) !== null).toBe(shown);
  },
);

it("opens the popup in create mode once the drag on the page has ended", async () => {
  await using open = await reader();

  await open.selectText();

  const verbs = [
    ...(open.popup()?.querySelectorAll<HTMLElement>("[data-zt-verb]") ?? []),
  ].map((node) => node.dataset.ztVerb);
  expect(verbs).toEqual([
    "highlight",
    "underline",
    "color-1",
    "color-2",
    "color-3",
    "color-4",
    "comment",
    "copy",
  ]);
});

it("places a drag that started beside the page, from the selection's own anchor", async () => {
  await using open = await reader();
  open.pageEl.getBoundingClientRect = () =>
    domRect({ ...PAGE_BOX, left: 200, right: 200 + PAGE_BOX.width });

  await open.selectText();

  expect(open.popup()).not.toBeNull();
  expect(open.selections[0]?.pointer?.anchor).toMatchObject({
    pageIndex: 0,
    glyph: "start",
  });
});

it("leaves a selection off the pages to the rest of the view", async () => {
  await using open = await reader();
  const chrome = open.containerEl.createDiv({ text: "(5 of 31)" });
  open.holdSelection(boxes(), chrome);

  open.creation.press(
    new PointerEvent("pointerdown", { clientX: 100, clientY: 100 }),
  );
  open.creation.settle();
  await open.settled();

  expect(open.selections).toEqual([]);
  expect(open.notices).toEqual([]);
});

it("hands the placement the drag's ends as points on the page", async () => {
  await using open = await reader();

  await open.selectText(boxes(), {
    release: { clientX: 300, clientY: 150 },
  });

  const pointer = open.selections[0]?.pointer;
  expect(pointer?.mode).toBe("chars");
  expect(pointOf(pointer?.anchor)).toEqual(
    pointOf({ pageIndex: 0, x: 100 / SCALE, y: PAGE_HEIGHT - 100 / SCALE }),
  );
  expect(pointOf(pointer?.head)).toEqual(
    pointOf({ pageIndex: 0, x: 300 / SCALE, y: PAGE_HEIGHT - 150 / SCALE }),
  );
});

it("places a press that never moved, as a long touch, by the ends of the selection it left", async () => {
  await using open = await reader();

  await open.selectText(boxes(), {
    release: { clientX: 100, clientY: 100 },
  });

  const pointer = open.selections[0]?.pointer;
  expect(pointer?.mode).toBe("chars");
  expect(pointer?.anchor).toMatchObject({ pageIndex: 0, glyph: "start" });
  expect(pointer?.head).toMatchObject({ pageIndex: 0, glyph: "end" });
});

it.each([
  { clicks: 2, mode: "words" },
  { clicks: 3, mode: "lines" },
])(
  "takes the click count $clicks of a press from its mousedown, and places it by $mode",
  async ({ clicks, mode }) => {
    await using open = await reader();
    open.holdSelection();
    const at = { bubbles: true, clientX: 100, clientY: 100 };

    // Chromium's pointerdown says 0; only the mousedown after it counts.
    open.textLayer.dispatchEvent(
      new PointerEvent("pointerdown", { ...at, detail: 0 }),
    );
    open.textLayer.dispatchEvent(
      new MouseEvent("mousedown", { ...at, detail: clicks }),
    );
    document.dispatchEvent(new PointerEvent("pointerup", at));
    await open.settled();

    expect(open.selections[0]?.pointer?.mode).toBe(mode);
  },
);

it("extends a Shift click from the anchor the selection keeps", async () => {
  await using open = await reader();

  await open.selectText(boxes(), {
    press: { shiftKey: true },
    release: { clientX: 300, clientY: 150 },
  });

  const pointer = open.selections[0]?.pointer;
  expect(pointer?.mode).toBe("chars");
  expect(pointer?.anchor).toMatchObject({ pageIndex: 0, glyph: "start" });
  expect(pointOf(pointer?.head)).toEqual(
    pointOf({ pageIndex: 0, x: 300 / SCALE, y: PAGE_HEIGHT - 150 / SCALE }),
  );
});

it("places a selection made from the keyboard once it rests", async () => {
  await using open = await reader();
  open.holdSelection();

  open.creation.changed();
  expect(open.selections).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  await open.settled();

  expect(open.popup()).not.toBeNull();
  const pointer = open.selections[0]?.pointer;
  expect(pointer?.mode).toBe("chars");
  expect(pointer?.anchor).toMatchObject({ pageIndex: 0, glyph: "start" });
  expect(pointer?.head).toMatchObject({ pageIndex: 0, glyph: "end" });
});

it("selects the text of the page in view on Ctrl+A, and nothing of the reader around it", async () => {
  await using open = await reader();
  open.containerEl.createDiv({ text: "(5 of 31)" });
  const selection = open.liveSelection(null);
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue(boxes() as never);

  const event = open.key({ key: "a", ctrlKey: true });
  await open.settled();

  expect(event.defaultPrevented).toBe(true);
  expect(selection.toString()).toBe("Scientific visualization");
  expect(open.popup()).not.toBeNull();
});

it("says so on Ctrl+A over a page with no text", async () => {
  await using open = await reader();
  open.textLayer.empty();
  open.liveSelection(null);

  open.key({ key: "a", ctrlKey: true });
  await open.settled();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("says the page is still loading on Ctrl+A while the page in view has no view yet", async () => {
  await using open = await reader({ currentPage: () => 4 });
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({
      x: 0,
      y: PAGE_BOX.bottom + 10,
      width: PAGE_BOX.width,
      height: 600,
    });
  const selection = open.liveSelection(null);

  open.key({ key: "a", ctrlKey: true });
  await open.settled();

  expect(selection.toString()).toBe("");
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("says the page is still loading on Ctrl+A before its text layer is drawn", async () => {
  await using open = await reader();
  open.textLayer.remove();
  const selection = open.liveSelection(null);

  open.key({ key: "a", ctrlKey: true });
  await open.settled();

  expect(selection.toString()).toBe("");
  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("anchors the popup under the lowest line in view of a selection taller than the view", async () => {
  const lines = Array.from(
    { length: 20 },
    (_, index) => [60, 740 - index * 30, 300, 750 - index * 30] as const,
  );
  await using open = await reader({
    selected: {
      pageIndex: 0,
      rects: lines.map((rect) => [...rect] as const),
      text: "Scientific visualization",
    },
  });
  const half = PAGE_BOX.height / 2;
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: half });

  await open.selectText(boxes(lines));

  expect(open.popup()).not.toBeNull();
  expect(open.notices).toEqual([]);
});

it("anchors the popup inside the scroller of pages, not in the strip of the view below it", async () => {
  const lines = Array.from(
    { length: 20 },
    (_, index) => [60, 740 - index * 30, 300, 750 - index * 30] as const,
  );
  const half = PAGE_BOX.height / 2;
  const scroller = document.body.createDiv();
  scroller.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: half });
  await using open = await reader({
    selected: {
      pageIndex: 0,
      rects: lines.map((rect) => [...rect] as const),
      text: "Scientific visualization",
    },
    pagesEl: () => scroller,
  });

  await open.selectText(boxes(lines));

  expect(open.popup()).not.toBeNull();
  expect(open.creation.anchor()?.y).toBeLessThanOrEqual(half);
});

it("anchors the popup of a selection taller than the view where it has room below, so it does not turn up over the text", async () => {
  const lines = Array.from(
    { length: 20 },
    (_, index) => [60, 740 - index * 30, 300, 750 - index * 30] as const,
  );
  const half = PAGE_BOX.height / 2;
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(half + 10);
  await using open = await reader({
    selected: {
      pageIndex: 0,
      rects: lines.map((rect) => [...rect] as const),
      text: "Scientific visualization",
    },
  });
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: half });

  await open.selectText(boxes(lines));

  expect(open.popup()).not.toBeNull();
  expect(open.creation.anchor()!.y + POPUP_ROOM).toBeLessThanOrEqual(half + 10);
});

it("opens the popup under a line whose bottom the scroller's edge cuts by a few pixels", async () => {
  const line = [QUOTE[0]];
  await using open = await reader({
    selected: {
      pageIndex: 0,
      rects: line.map((rect) => [...rect] as const),
      text: "Scientific visualization",
    },
  });
  const { bottom } = clientBox(QUOTE[0]);
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: bottom - 3 });

  await open.selectText(boxes(line));

  expect(open.popup()).not.toBeNull();
  expect(open.notices).toEqual([]);
  expect(open.creation.anchor()?.y).toBe(bottom - 3);
});

it("says so when the selection has left the view by the time it is placed", async () => {
  await using open = await reader();

  open.startSelecting();
  // The drag scrolled the view on past the page before the placement landed.
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({
      x: 0,
      y: PAGE_BOX.bottom + 10,
      width: PAGE_BOX.width,
      height: 600,
    });
  await open.settled();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("leaves a selection of white space alone, as a double click on a space makes", async () => {
  await using open = await reader();
  const space = open.textLayer.createSpan({ text: " " });
  open.holdSelection(boxes(), space);
  const at = { bubbles: true, clientX: 100, clientY: 100 };

  space.dispatchEvent(new PointerEvent("pointerdown", { ...at, detail: 0 }));
  space.dispatchEvent(new MouseEvent("mousedown", { ...at, detail: 2 }));
  document.dispatchEvent(new PointerEvent("pointerup", at));
  await open.settled();

  expect(open.selections).toEqual([]);
  expect(open.notices).toEqual([]);
  expect(open.popup()).toBeNull();
});

it("places a long touch that the browser cancels, once the selection rests", async () => {
  await using open = await reader();
  open.holdSelection();
  const touch = { pointerId: 7, pointerType: "touch" };

  open.creation.press(
    new PointerEvent("pointerdown", { ...touch, clientX: 100, clientY: 100 }),
  );
  open.creation.cancel(new PointerEvent("pointercancel", touch));
  await vi.advanceTimersByTimeAsync(1000);
  await open.settled();

  expect(open.popup()).not.toBeNull();
});

it("drops a keyboard selection still resting when the reader closes", async () => {
  await using open = await reader();
  open.holdSelection();
  open.creation.changed();

  open.creation[Symbol.dispose]();
  await vi.advanceTimersByTimeAsync(1000);

  expect(open.selections).toEqual([]);
});

it("moves the native selection onto what the placement saves", async () => {
  await using open = await reader({
    selected: { pageIndex: 0, rects: [WORD], text: "visualization" },
    placement: {
      via: "pointer",
      visible: {
        start: { pageIndex: 0, offset: 11 },
        end: { pageIndex: 0, offset: 24 },
      },
    },
  });

  await open.selectText(boxes(), { rectsOf: wordRects });

  expect(window.getSelection()?.toString()).toBe("visualization");
  expect(open.popup()).not.toBeNull();
});

it("keeps the native selection where moving it would leave what the placement saves", async () => {
  await using open = await reader({
    placement: {
      via: "pointer",
      visible: {
        start: { pageIndex: 0, offset: 11 },
        end: { pageIndex: 0, offset: 24 },
      },
    },
  });

  await open.selectText(boxes(), { rectsOf: wordRects });

  expect(window.getSelection()?.toString()).toBe("Scientific visualization");
  expect(open.popup()).not.toBeNull();
});

it("says a pointer placement cannot be placed when what it saves lies away from what the page shows", async () => {
  await using open = await reader({
    selected: { pageIndex: 0, rects: [WORD], text: "visualization" },
    placement: { via: "pointer" },
  });

  await open.selectText();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
  expect(window.getSelection()?.toString()).toBe("Scientific visualization");
});

it.each([
  { off: SHOWN_TOLERANCE - 1, opens: true },
  { off: SHOWN_TOLERANCE + 1, opens: false },
])(
  "opens the popup for a pointer placement $off PDF units from what the page shows: $opens",
  async ({ off, opens }) => {
    await using open = await reader({
      selected: {
        pageIndex: 0,
        rects: QUOTE.map(
          ([x1, y1, x2, y2]) => [x1 + off, y1, x2 + off, y2] as const,
        ),
        text: "Scientific visualization",
      },
      placement: { via: "pointer" },
    });

    await open.selectText();

    expect(open.popup() !== null).toBe(opens);
    expect(open.notices).toHaveLength(opens ? 0 : 1);
  },
);

it("holds a placement by text to no distance, as it saves what the page shows", async () => {
  await using open = await reader({
    selected: { pageIndex: 0, rects: [WORD], text: "Scientific visualization" },
  });

  await open.selectText();

  expect(open.popup()).not.toBeNull();
  expect(open.notices).toEqual([]);
});

it("keeps the first two pages of a longer selection, and says so", async () => {
  await using open = await reader({ placement: { trimmed: true } });

  await open.selectText();

  expect(open.popup()).not.toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("says why when the page's text cannot be read", async () => {
  await using open = await reader({ unreadable: true });

  await open.selectText();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("says why when no document stands to read a selection from", async () => {
  await using open = await reader({ noDocument: true });

  await open.selectText();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("places a selection made while a create saves, once the create ends", async () => {
  await using open = await reader();
  await open.selectText();
  const answer = open.disk.holdWrites();
  open.press("h");

  open.startSelecting();
  answer();
  await open.settled();

  expect(open.drafts).toHaveLength(1);
  expect(open.popup()).not.toBeNull();
});

it("reads the selection off the page's text layer", async () => {
  await using open = await reader();

  await open.selectText();

  expect(open.selections).toMatchObject([
    {
      text: "Scientific visualization",
      pages: [
        expect.objectContaining({
          pageIndex: 0,
          layerText: "Scientific visualization",
          start: 0,
          end: 24,
        }),
      ],
    },
  ]);
});

it("writes the rectangles and the text the page's characters give", async () => {
  const selected = {
    pageIndex: 0,
    rects: [[58.054, 601.98, 211.489, 610.112]],
    nextPageRects: [[58.05, 263.92, 211.46, 272.05]],
    text: "this process",
  } as SelectedText;
  await using open = await reader({ selected });
  await open.selectText();

  open.press("h");
  await open.settled();

  const position = {
    pageIndex: 0,
    rects: selected.rects,
    nextPageRects: selected.nextPageRects,
  };
  expect(open.sorted).toEqual([position]);
  expect(open.drafts).toEqual([
    expect.objectContaining({ text: "this process", position }),
  ]);
});

it("says why when the page's characters cannot place a selection", async () => {
  await using open = await reader({ selected: null });

  await open.selectText();

  expect(open.popup()).toBeNull();
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("opens nothing for a selection that collapsed before it was placed", async () => {
  await using open = await reader();

  open.startSelecting();
  vi.spyOn(window, "getSelection").mockReturnValue(
    selectionOf({ rangeCount: 0, isCollapsed: true }),
  );
  await open.settled();

  expect(open.popup()).toBeNull();
});

it("saves the comment with the create from the sheet's commit, named for the mark", async () => {
  await using open = await reader();
  await open.selectText();

  open.press("c");
  const editor = commentView(open.popup()!)!;
  editor.dispatch({ changes: { from: 0, insert: "worth quoting" } });
  const commit = open
    .popup()!
    .querySelector<HTMLButtonElement>("button.mod-cta")!;

  commit.click();
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
});

const LAPSED: EditingCapability = {
  kind: "read-only",
  reason: "zotero-unavailable",
};

const OUT_OF_VIEW = domRect({ ...PAGE_BOX, top: -5000, bottom: -3000 });

type Reader = Awaited<ReturnType<typeof reader>>;

function typeComment(open: Reader, text: string) {
  open.press("c");
  commentView(open.popup()!)!.dispatch({ changes: { from: 0, insert: text } });
}

function scrollAway(open: Reader) {
  open.pageEl.getBoundingClientRect = () => OUT_OF_VIEW;
  open.sync();
}

function scrollBack(open: Reader) {
  open.pageEl.getBoundingClientRect = () => domRect(PAGE_BOX);
  open.sync();
}

const typedIn = (open: Reader) => {
  const popup = open.popup();
  return popup && commentView(popup)?.state.doc.toString();
};

it.each<[string, (open: Reader) => void]>([
  ["the text leaves the view", scrollAway],
  ["the user presses outside", (open) => open.pressEmpty()],
  [
    "another annotation is selected",
    (open) => update(open.surface, selectMark("PUPR5FG5", { quiet: true })),
  ],
  [
    "several annotations are selected",
    (open) => update(open.surface, selectGroup(["PUPR5FG5", "WORD2222"])),
  ],
  ["a drawing tool is taken", (open) => update(open.surface, arm("ink"))],
  ["the view closes", (open) => open.close()],
])(
  "saves the highlight with the typed comment when %s",
  async (_, closePopup) => {
    await using open = await reader();
    await open.selectText();
    typeComment(open, "worth quoting");

    closePopup(open);
    await open.settled();

    expect(open.drafts).toMatchObject([
      {
        type: "highlight",
        text: "Scientific visualization",
        comment: "worth quoting",
      },
    ]);
    expect(open.popup()).toBeNull();
    expect(open.revealed).toEqual([]);
  },
);

effectIt.effect.each<[string, (open: Reader) => void]>([
  ["the text leaves the view", scrollAway],
  ["the view closes or shows another PDF", (open) => open.close()],
])(
  "stores a highlight of the online library with its typed comment one time with no network when %s",
  ([, closePopup]) =>
    Effect.gen(function* () {
      const online = yield* onlineRepository({ sends: true });
      online.zotero.network.connected = false;
      const open = yield* Effect.acquireDisposable(
        Effect.promise(() => reader({ annotations: online.service })),
      );
      yield* Effect.promise(() => open.selectText());
      typeComment(open, "worth quoting");

      closePopup(open);
      yield* Effect.promise(async () => open.settled());

      expect(online.disk.records()).toMatchObject([
        { wish: { changes: { comment: { to: "worth quoting" } } } },
      ]);
      expect(open.reportCreateFailure).not.toHaveBeenCalled();
    }),
);

function showApp(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  document.dispatchEvent(new Event("visibilitychange"));
}

effectIt.effect(
  "stores a highlight one time when a phone hides the app, and goes on in its comment",
  () =>
    Effect.gen(function* () {
      setMockPlatform({ isMobile: true });
      const online = yield* onlineRepository({ sends: true });
      online.zotero.network.connected = false;
      const selection = readerSelection();
      const open = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          reader({ annotations: online.service, readerSelection: selection }),
        ),
      );
      const quote = onPage(0, "Scientific visualization");
      selection.select({ text: quote.text, pages: [quote] });
      yield* Effect.promise(async () => open.settled());
      typeComment(open, "worth quoting");

      showApp(true);
      yield* Effect.promise(async () => open.settled());
      const stored = online.disk.records();
      showApp(false);
      selection.select(null);
      yield* Effect.promise(async () => open.settled());

      expect(stored).toMatchObject([
        { wish: { changes: { comment: { to: "worth quoting" } } } },
      ]);
      expect(online.disk.records()).toHaveLength(1);
      expect(open.revealedWith).toEqual([{ commenting: true }]);
    }),
);

it.each<[string, { isMobile: boolean; write: (open: Reader) => void }]>([
  [
    "a selection with no comment on a phone",
    { isMobile: true, write: () => undefined },
  ],
  [
    "a comment that cannot be saved on a phone",
    {
      isMobile: true,
      write: (open) => {
        typeComment(open, "worth quoting");
        update(open.surface, ingestCapability(LAPSED, NOW));
      },
    },
  ],
  [
    "a typed comment on a computer",
    { isMobile: false, write: (open) => typeComment(open, "worth quoting") },
  ],
])("leaves %s open when the app is hidden", async (_, { isMobile, write }) => {
  setMockPlatform({ isMobile });
  await using open = await reader();
  await open.selectText();
  write(open);
  const typed = typedIn(open);

  showApp(true);
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(open.popup()).not.toBeNull();
  expect(typedIn(open)).toBe(typed);
});

it("saves the typed comment on its own text when the user selects other text", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");

  await open.selectText();
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
  expect(open.popup()).not.toBeNull();
  expect(typedIn(open)).toBeUndefined();
});

const pressIcon = (open: Reader, verb: string) =>
  open.popup()!.querySelector<HTMLElement>(`[data-zt-verb="${verb}"]`)!.click();

it("hides and shows the typed comment with its icon", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");

  pressIcon(open, "comment");
  expect(open.popup()).not.toBeNull();
  expect(typedIn(open)).toBeUndefined();

  pressIcon(open, "comment");
  expect(typedIn(open)).toBe("worth quoting");
  expect(open.drafts).toEqual([]);
});

it.each<[string, (open: Reader) => void]>([
  ["a color", (open) => pressIcon(open, "color-2")],
  ["a scroll", scrollAway],
])(
  "saves a hidden comment with %s, and starts the next highlight empty",
  async (_, save) => {
    await using open = await reader();
    await open.selectText();
    typeComment(open, "worth quoting");
    pressIcon(open, "comment");

    save(open);
    await open.settled();
    scrollBack(open);
    await open.selectText();
    open.press("c");

    expect(open.drafts.map(({ comment }) => comment)).toEqual([
      "worth quoting",
    ]);
    expect(typedIn(open)).toBe("");
  },
);

const escapeField = (open: Reader) =>
  commentView(open.popup()!)!.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

it.each<[string, (open: Reader) => void]>([
  ["in its field", escapeField],
  [
    "in the page while its field is hidden",
    (open) => {
      pressIcon(open, "comment");
      open.press("Escape");
    },
  ],
])(
  "saves the typed comment on Escape %s, and ends its selection",
  async (_, escape) => {
    await using open = await reader();
    await open.selectText();
    typeComment(open, "worth quoting");

    escape(open);
    expect(open.popup()).toBeNull();
    expect(window.getSelection()!.isCollapsed).toBe(true);
    await open.settled();

    expect(open.stored.map(({ comment }) => comment)).toEqual([
      "worth quoting",
    ]);
    expect(open.drafts).toHaveLength(1);
  },
);

it("keeps a typed comment that cannot be saved on Escape in its field and in the page, and says why", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");
  update(open.surface, ingestCapability(LAPSED, NOW));
  const said = {
    reason: blockedReason(LAPSED, NOW),
    mayHaveArrived: false,
    kept: true,
  };

  escapeField(open);
  expect(open.focusReader).toHaveBeenCalledOnce();
  expect(open.reportCreateFailure.mock.calls).toEqual([[said]]);
  open.press("Escape");
  await open.settled();

  expect(typedIn(open)).toBe("worth quoting");
  expect(open.reportCreateFailure.mock.calls).toEqual([[said], [said]]);
  expect(open.drafts).toEqual([]);
});

it("saves a typed comment one time when its save button is pressed and the text then leaves the view", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");

  open.popup()!.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
  scrollAway(open);
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
});

it.each<[string, (open: Reader) => void]>([
  ["the text leaves the view", scrollAway],
  ["the user presses outside", (open) => open.pressEmpty()],
  [
    "the save button is pressed before the text leaves the view",
    (open) => {
      open.popup()!.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
      scrollAway(open);
    },
  ],
])(
  "brings the typed comment back when the device does not store it after %s",
  async (_, closePopup) => {
    await using open = await reader();
    await open.selectText();
    typeComment(open, "worth quoting");
    open.disk.refuseNextWrite();

    closePopup(open);
    await open.settled();
    scrollBack(open);

    expect(typedIn(open)).toBe("worth quoting");
    expect(open.reportCreateFailure).toHaveBeenCalledOnce();
    open.pressEmpty();
    await open.settled();
    expect(open.stored.map(({ comment }) => comment)).toEqual([
      "worth quoting",
    ]);
  },
);

it("keeps a typed comment that cannot be saved, and says why once its text leaves the view", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");
  update(open.surface, ingestCapability(LAPSED, NOW));

  open.pressEmpty();
  update(open.surface, selectMark("PUPR5FG5", { quiet: true }));
  expect(typedIn(open)).toBe("worth quoting");
  expect(open.reportCreateFailure).not.toHaveBeenCalled();

  scrollAway(open);
  open.sync();
  expect(open.popup()).toBeNull();
  expect(open.reportCreateFailure.mock.calls).toEqual([
    [{ reason: blockedReason(LAPSED, NOW), mayHaveArrived: false, kept: true }],
  ]);

  scrollBack(open);
  expect(typedIn(open)).toBe("worth quoting");
  expect(open.drafts).toEqual([]);
});

it("commits a released selection at once while a tool is armed", async () => {
  await using open = await reader();

  open.press("u");
  await open.selectText();
  await open.settled();

  expect(open.drafts.map(({ type }) => type)).toEqual(["underline"]);
  expect(current(open.surface).floating).toMatchObject({
    kind: "selected",
    key: open.stored[0]!.key,
  });
});

it("is inert inside a text field", async () => {
  await using open = await reader();
  open.creation.mountToolbar(open.slot);
  const field = open.containerEl.createEl("input");

  for (const key of ["h", "u", "3", "c", "Escape"]) {
    expect(open.press(key, field).defaultPrevented).toBe(false);
  }

  expect(
    open.slot
      .querySelector('[data-zt-tool="highlight"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("false");
});

it("writes nothing under a block, and leaves the notice to the binding", async () => {
  await using open = await reader({
    capability: { kind: "read-only", reason: "zotero-unavailable" },
  });
  await open.selectText();

  open.press("h");
  await open.settled();

  expect(open.drafts).toEqual([]);
});

it("keeps the popup while the comment sheet holds the caret", async () => {
  await using open = await reader();
  await open.selectText();
  open.press("c");

  vi.spyOn(window, "getSelection").mockReturnValue(
    selectionOf({ rangeCount: 0, isCollapsed: true }),
  );
  open.creation.changed();

  expect(open.popup()).not.toBeNull();
});

it("keeps the comment sheet and its text through capability announcements", async () => {
  await using open = await reader();
  await open.selectText();
  open.press("c");
  const editor = commentView(open.popup()!)!;
  editor.dispatch({ changes: { from: 0, insert: "worth quoting" } });

  update(open.surface, ingestCapability({ kind: "writable" }, NOW));
  expect(commentView(open.popup()!)).toBe(editor);

  update(
    open.surface,
    ingestCapability({ kind: "read-only", reason: "zotero-unavailable" }, NOW),
  );
  expect(commentView(open.popup()!)).toBe(editor);
  expect(editor.state.doc.toString()).toBe("worth quoting");
  expect(editor.state.readOnly).toBe(false);
});

it("creates a drag released while an armed create is still in flight, once that create ends", async () => {
  await using open = await reader();
  const answer = open.disk.holdWrites();
  open.press("u");
  open.startSelecting();
  await vi.waitFor(() => expect(open.sorted).toHaveLength(1));

  open.startSelecting();
  answer();
  await open.settled();

  expect(open.drafts.map(({ type }) => type)).toEqual([
    "underline",
    "underline",
  ]);
});

const LETTER_AT_ORIGIN = {
  left: 0,
  top: 0,
  right: 612,
  bottom: 792,
  width: 612,
  height: 792,
} as DOMRect;

const MARK = annotation("PUPR5FG5", "highlight", {
  pageIndex: 0,
  rects: [[265.833, 611.202, 374.503, 620.019]],
});

function pointerOn(pageEl: HTMLElement, containerEl: HTMLElement) {
  return (
    type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
    [x, y]: [number, number],
    pointerId = 1,
  ) =>
    (type === "pointerdown" ? pageEl : containerEl).dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        pointerId,
        button: 0,
        bubbles: true,
        cancelable: true,
      }),
    );
}

async function imageReader(
  capability?: EditingCapability,
  {
    colors,
    closed = false,
    structure: given,
    annotations,
  }: {
    colors?: ToolColorStore;
    closed?: boolean;
    structure?: () => PdfTextStructure | null;
    annotations?: AnnotationRepository["Service"];
  } = {},
) {
  const stack = new AsyncDisposableStack();
  const containerEl = document.body.createDiv();
  stack.defer(() => containerEl.remove());
  const pagesEl = containerEl.createDiv();
  const page = pageView();
  pagesEl.append(page.div);
  page.div.getBoundingClientRect = () => LETTER_AT_ORIGIN;
  vi.spyOn(window, "getSelection").mockReturnValue(
    selectionOf({
      rangeCount: 0,
      isCollapsed: true,
      removeAllRanges: () => undefined,
    }),
  );
  const structure = {
    page: vi.fn(async () => ({})),
    pageLabels: vi.fn(async () => ["1"]),
    sortIndex: vi.fn(async () => "00000|000100|00100"),
    pageLabel: vi.fn(async () => "1"),
  };
  const surfaces = await readerOverZotero(stack, {
    containerEl,
    colors,
    page: page,
    records: [MARK],
    capability,
    structure: closed ? null : (given ?? (structure as never)),
    pagesEl: () => pagesEl,
    annotations,
  });
  useFakeTimers();
  const slot = document.body.createDiv();
  surfaces.creation.mountToolbar(slot);
  update(surfaces.surface, arm("image"));

  const pointer = pointerOn(page.div, containerEl);
  return {
    ...surfaces,
    containerEl,
    slot,
    get drafts() {
      return surfaces.newMarks.firstSaves;
    },
    get stored() {
      return surfaces.newMarks.stored;
    },
    structure,
    pointer,
    page,
    pagesEl,
    finger: finger(page.div, pagesEl),
    async drag(from: [number, number], to: [number, number]) {
      pointer("pointerdown", from);
      pointer("pointermove", to);
      pointer("pointerup", to);
      await surfaces.settled();
    },
    key(name: string) {
      surfaces.key({ key: name });
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

type ImageReader = Awaited<ReturnType<typeof imageReader>>;

it("reports a press while editing is not live, and captures nothing", async () => {
  await using open = await imageReader({
    kind: "read-only",
    reason: "zotero-unavailable",
  });

  await open.drag([100, 100], [300, 300]);

  expect(open.gestures.reportBlockedGesture).toHaveBeenCalledOnce();
  expect(open.drafts).toEqual([]);
  expect(current(open.surface).floating).toEqual({ kind: "none" });
});

async function toolReader(
  tool: "note" | "text" | "ink",
  ...args: Parameters<typeof imageReader>
) {
  const open = await imageReader(...args);
  open.slot.querySelector<HTMLElement>(`[data-zt-tool="${tool}"]`)!.click();
  return open;
}

it.each(["note", "ink"] as const)(
  "makes one %s for each touch of a finger",
  async (tool) => {
    await using open = await toolReader(tool);

    for (const x of [100, 200, 300]) {
      update(open.surface, arm(tool));
      open.finger({ x, y: 300 });
      await open.settled();
    }

    expect(open.drafts.map(({ type }) => type)).toEqual([tool, tool, tool]);
  },
);

it.each(["image", "ink"] as const)(
  "draws with the %s tool where a finger moves, with no scroll and no swipe of Obsidian",
  async (tool) => {
    await using open = await imageReader();
    update(open.surface, arm(tool));

    const moved = open.finger({ x: 100, y: 100 }, { x: 300, y: 300 });
    await open.settled();

    expect(moved).toEqual({ scrolled: false, swiped: false });
    expect(open.drafts.map(({ type }) => type)).toEqual([tool]);
  },
);

it("makes a note for a tap whose finger moves a little, and none for a swipe", async () => {
  await using open = await toolReader("note");

  expect(open.finger({ x: 100, y: 300 }, { x: 130, y: 300 })).toEqual({
    scrolled: true,
    swiped: true,
  });
  finger(open.page.div, open.pagesEl, { pageFits: true })(
    { x: 100, y: 300 },
    { x: 130, y: 300 },
  );
  open.finger({ x: 200, y: 300 }, { x: 206, y: 300 });
  await open.settled();

  expect(open.drafts.map(({ position }) => position)).toEqual([
    { pageIndex: 0, rects: [[189, 481, 211, 503]] },
  ]);
});

it("leaves a note by the page edge unclamped, as Zotero does", async () => {
  await using open = await toolReader("note");

  open.pointer("pointerdown", [5, 787]);
  open.pointer("pointerup", [5, 787]);
  await open.settled();

  expect(open.drafts.map(({ position }) => position)).toEqual([
    { pageIndex: 0, rects: [[-6, -6, 16, 16]] },
  ]);
});

it.each([
  [
    "a second pointer's press",
    (open: ImageReader) => open.pointer("pointerdown", [200, 200], 2),
  ],

  ["the tool standing down", (open: ImageReader) => open.key("Escape")],
])("creates no note from a press %s discarded", async (_, discard) => {
  await using open = await toolReader("note");

  open.pointer("pointerdown", [100, 100]);
  discard(open);
  open.pointer("pointerup", [100, 100]);
  open.pointer("pointerup", [200, 200], 2);
  await open.settled();

  expect(open.drafts).toEqual([]);
});

it("creates one ink stroke as Zotero smooths it, and stays armed", async () => {
  await using open = await toolReader("ink");

  await open.drag([100, 100], [110, 100]);

  const position = {
    pageIndex: 0,
    width: 2,
    paths: [
      [
        100, 692, 101.875, 692, 103.75, 692, 106.25, 692, 108.125, 692, 109.375,
        692,
      ],
    ],
  };
  expect(open.structure.sortIndex).toHaveBeenCalledWith(position);
  expect(open.drafts).toEqual([
    {
      type: "ink",
      color: "#2ea8e5",
      comment: "",
      pageLabel: "1",
      sortIndex: "00000|000100|00100",
      position,
    },
  ]);
  expect(open.revealed).toEqual([]);
  expect(current(open.surface)).toMatchObject({
    floating: { kind: "none" },
    armed: "ink",
    liveStroke: null,
  });
});

function secondInkView(open: ImageReader) {
  const containerEl = document.body.createDiv();
  const page = pageView();
  containerEl.append(page.div);
  page.div.getBoundingClientRect = () => LETTER_AT_ORIGIN;
  const surfaces = readerSurfaces({
    containerEl,
    page: page,
    records: current(open.surface).records,
    structure: open.structure as never,
    annotations: open.service,
    bridge: open.bridge,
  });
  update(surfaces.surface, arm("ink"));
  const pointer = pointerOn(page.div, containerEl);
  return {
    async drag(from: [number, number], to: [number, number]) {
      pointer("pointerdown", from);
      pointer("pointermove", to);
      pointer("pointerup", to);
      await surfaces.settled();
    },
    [Symbol.dispose]() {
      surfaces[Symbol.dispose]();
      containerEl.remove();
    },
  };
}

it("names every stroke its own group, in one reader and across two", async () => {
  await using one = await toolReader("ink");
  one.repository.openHistory("RGRPDF24");
  await one.drag([100, 100], [110, 100]);
  await one.drag([100, 120], [110, 120]);

  using other = secondInkView(one);
  await other.drag([100, 140], [110, 140]);

  const held = () => one.stored.map(({ key }) => key);
  const strokes = held();
  expect(strokes).toHaveLength(3);
  await one.repository.undo("RGRPDF24");
  expect(held()).toEqual(strokes.slice(0, 2));
  await one.repository.undo("RGRPDF24");
  expect(held()).toEqual(strokes.slice(0, 1));
  await one.repository.undo("RGRPDF24");
  expect(held()).toEqual([]);
});

it("keeps a stroke run off the page on the page it began on", async () => {
  await using open = await toolReader("ink");

  await open.drag([600, 100], [700, 100]);

  const { position } = open.drafts[0]!;
  const [path] = "paths" in position ? position.paths : [];
  expect(Math.max(...path!.filter((_, index) => index % 2 === 0))).toBe(611.25);
});

it.each([
  [
    "a second pointer's press",
    (open: ImageReader) => open.pointer("pointerdown", [200, 200], 2),
  ],
  [
    "a pointer cancel",
    (open: ImageReader) => open.pointer("pointercancel", [150, 150]),
  ],
  [
    "a lost capture",
    (open: ImageReader) =>
      open.containerEl.dispatchEvent(
        new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true }),
      ),
  ],
  [
    "a tool change",
    (open: ImageReader) => update(open.surface, arm("highlight")),
  ],
])("creates nothing from a stroke %s discarded", async (_, discard) => {
  await using open = await toolReader("ink");

  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointermove", [150, 150]);
  discard(open);
  open.pointer("pointerup", [150, 150]);
  open.pointer("pointerup", [200, 200], 2);
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(current(open.surface).liveStroke).toBeNull();
});

it("saves a stroke in the colour it was pressed in", async () => {
  await using open = await toolReader("ink");
  const pressed = current(open.surface).colors.ink;

  open.pointer("pointerdown", [100, 100]);
  open.key("5");
  open.pointer("pointerup", [100, 100]);
  await open.settled();
  expect(open.drafts).toHaveLength(1);

  expect(current(open.surface).colors.ink).toBe(ANNOTATION_COLORS[4]);
  expect(pressed).not.toBe(ANNOTATION_COLORS[4]);
  expect(open.drafts[0]!.color).toBe(pressed);
});

it("creates an image while an ink stroke still saves", async () => {
  await using open = await toolReader("ink");
  const inkAnswered = Promise.withResolvers<void>();
  const create = open.service.createAnnotation.bind(open.service);
  const creating = vi
    .spyOn(open.service, "createAnnotation")
    .mockImplementationOnce((...args) =>
      Effect.andThen(
        Effect.promise(() => inkAnswered.promise),
        create(...args),
      ),
    );
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  await vi.waitFor(() => expect(creating).toHaveBeenCalledOnce());

  update(open.surface, arm("image"));
  open.pointer("pointerdown", [300, 292]);
  open.pointer("pointermove", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  await vi.waitFor(() => expect(open.revealed).toHaveLength(1));

  expect(open.stored.map(({ type }) => type)).toEqual(["image"]);
  inkAnswered.resolve();
  await vi.waitFor(() =>
    expect(open.stored.map(({ type }) => type)).toContain("ink"),
  );
});

it("draws while an earlier stroke saves, and creates in release order", async () => {
  await using open = await toolReader("ink");
  const answerFirst = open.disk.holdWrites();

  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  open.pointer("pointerdown", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await vi.waitFor(() => expect(open.drafts).toHaveLength(1));

  expect(
    current(open.surface).pendingStrokes.map(({ paths }) => paths),
  ).toEqual([[[100, 692]], [[200, 592]]]);
  answerFirst();
  const answerSecond = open.disk.holdWrites();
  await vi.waitFor(() => expect(open.drafts).toHaveLength(2));
  answerSecond();
  await open.settled();

  expect(open.drafts.map(({ position }) => position)).toEqual([
    { pageIndex: 0, width: 2, paths: [[100, 692]] },
    { pageIndex: 0, width: 2, paths: [[200, 592]] },
  ]);
});

it("sends no stroke still waiting behind a create when its view closes", async () => {
  await using open = await toolReader("ink");
  const answerFirst = open.disk.holdWrites();
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  open.pointer("pointerdown", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await vi.waitFor(() => expect(open.drafts).toHaveLength(1));

  open[Symbol.dispose]();
  answerFirst();
  await open.settled();

  expect(open.drafts.map(({ position }) => position)).toEqual([
    { pageIndex: 0, width: 2, paths: [[100, 692]] },
  ]);
  expect(open.reportCreateFailure).not.toHaveBeenCalled();
  expect(open.gestures.reportBlockedGesture).not.toHaveBeenCalled();
});

it("takes a stroke that the device does not store off the page, and saves the next", async () => {
  await using open = await toolReader("ink");
  open.disk.refuseNextWrite();

  await open.drag([100, 100], [150, 150]);
  expect(current(open.surface).pendingStrokes).toEqual([]);

  await open.drag([200, 200], [250, 250]);
  expect(open.stored).toHaveLength(1);
});

it("takes a stroke off the page and says why when editing lapsed while it waited", async () => {
  await using open = await toolReader("ink");
  const answer = open.disk.holdWrites();
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  open.pointer("pointerdown", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await vi.waitFor(() => expect(open.drafts).toHaveLength(1));

  update(
    open.surface,
    ingestCapability({ kind: "read-only", reason: "zotero-unavailable" }, NOW),
  );
  answer();
  await open.settled();

  expect(open.drafts).toHaveLength(1);
  expect(open.gestures.reportBlockedGesture).toHaveBeenCalledOnce();
  const { records, pendingStrokes } = current(open.surface);
  expect(records.map(({ key, type }) => [key, type])).toContainEqual([
    open.stored[0]!.key,
    "ink",
  ]);
  expect(pendingStrokes).toEqual([]);
});

it("finishes a stroke that reaches the position ceiling as its own Annotation, and draws on with the pointer held", async () => {
  await using open = await toolReader("ink");
  open.repository.openHistory("RGRPDF24");
  const samples = Array.from({ length: 3000 }, (_, index): [number, number] => {
    const row = Math.floor(index / 150);
    const column = index % 150;
    return [
      100 + 3 * (row % 2 === 0 ? column : 149 - column),
      60 + 12 * row + (index % 2) * 5,
    ];
  });

  open.pointer("pointerdown", samples[0]!);
  for (const sample of samples.slice(1)) open.pointer("pointermove", sample);
  await vi.waitFor(() => expect(open.drafts).toHaveLength(1));

  expect(open.creation.capturing).toBe(true);
  expect(current(open.surface)).toMatchObject({ armed: "ink" });
  open.pointer("pointerup", samples.at(-1)!);
  await open.settled();
  expect(open.drafts).toHaveLength(2);

  const [first, second] = open.drafts.map(({ position }) => position);
  expect(writePosition(first!).length).toBeLessThanOrEqual(MAX_POSITION_LENGTH);
  expect(first).toMatchObject({ pageIndex: 0, width: 2 });
  expect(second).toMatchObject({ pageIndex: 0, width: 2 });
  const firstPath = "paths" in first! ? first.paths[0]! : [];
  const secondPath = "paths" in second! ? second.paths[0]! : [];
  expect(secondPath.slice(0, 2)).toEqual(firstPath.slice(-2));
  expect(firstPath.slice(0, 2)).toEqual([samples[0]![0], 792 - samples[0]![1]]);
  expect(current(open.surface)).toMatchObject({
    armed: "ink",
    liveStroke: null,
  });
  await open.repository.undo("RGRPDF24");
  expect(open.stored).toEqual([]);
});

function halfEmContext() {
  let fontSize = 0;
  return {
    set font(font: string) {
      fontSize = Number.parseFloat(font);
    },
    measureText: (text: string) => ({ width: (text.length * fontSize) / 2 }),
  };
}

function typeDraft(
  open: Pick<ImageReader, "pointer" | "creation">,
  text: string,
) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    halfEmContext() as never,
  );
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointerup", [100, 100]);
  open.creation.typeDraft(text);
}

function closingDocument() {
  let closed = false;
  const read = async <T>(value: T): Promise<T> => {
    if (closed) throw new Error("Worker was destroyed");
    return value;
  };
  const source: PdfPageSource = {
    numPages: 1,
    getViewBox: () => read([0, 0, 612, 792]),
    getChars: () => read([]),
    getCatalogPageLabels: () => read(null),
  };
  const structure = new PdfTextStructure(source);
  return {
    structure: () => (closed ? null : structure),
    read: async () => {
      await Promise.all([structure.page(0), structure.pageLabels()]);
    },
    close: () => {
      closed = true;
    },
  };
}

const STOPPED: EditingCapability = {
  kind: "read-only",
  reason: "zotero-unavailable",
};

const typedOnPage = (open: Pick<ImageReader, "surface">) =>
  selectTextDraft(current(open.surface))?.text ?? null;

async function notStored() {
  const open = await toolReader("text");
  open.disk.refuseNextWrite();
  typeDraft(open, "Typed");
  open.key("Escape");
  await open.settled();
  return open;
}

interface OpenField
  extends
    AsyncDisposable,
    Pick<
      ImageReader,
      | "adjustRepositoryClock"
      | "commentClosed"
      | "disk"
      | "reportCreateFailure"
      | "service"
      | "settled"
      | "stored"
      | "surface"
      | "zotero"
    > {
  escape: () => void;
  shown: () => string | null;
}

const KINDS = ["comment", "text annotation"] as const;
const WRITING: Record<
  (typeof KINDS)[number],
  {
    type: string;
    write: (
      annotations?: AnnotationRepository["Service"],
    ) => Promise<OpenField>;
  }
> = {
  comment: {
    type: "highlight",
    write: async (annotations) => {
      const open = await reader({ annotations });
      await open.selectText();
      typeComment(open, "Typed words");
      return Object.assign(open, {
        escape: () => escapeField(open),
        shown: () => typedIn(open) ?? null,
      });
    },
  },
  "text annotation": {
    type: "text",
    write: async (annotations) => {
      const open = await toolReader("text", undefined, { annotations });
      typeDraft(open, "Typed words");
      return Object.assign(open, {
        escape: () => open.key("Escape"),
        shown: () => typedOnPage(open),
      });
    },
  },
};

effectIt.effect.each(KINDS)(
  "gives Zotero a %s one time after Obsidian ended with its field open",
  (kind) =>
    Effect.gen(function* () {
      const { type, write } = WRITING[kind];
      const open = yield* Effect.acquireDisposable(
        Effect.promise(() => write()),
      );
      const { service, zotero, disk } = open;
      yield* Effect.promise(() => open.adjustRepositoryClock("5 seconds"));
      expect(zotero.added()).toEqual([]);
      yield* service.saveTyped;

      const stack = yield* scopedStack;
      const after = yield* Effect.promise(() =>
        writable(stack, zotero.answers, { disk: deviceDisk(disk.records()) }),
      );
      yield* after.arrived;

      expect(zotero.added()).toMatchObject([{ type, comment: "Typed words" }]);
    }),
);

effectIt.effect.each(KINDS)(
  "gives zotero.org a %s one time after Obsidian ended with its field open",
  (kind) =>
    Effect.gen(function* () {
      const { type, write } = WRITING[kind];
      const { service, disk, zotero } = yield* onlineRepository({
        sends: true,
      });
      yield* Effect.acquireDisposable(Effect.promise(() => write(service)));
      yield* TestClock.adjust("5 seconds");
      expect(zotero.writes()).toEqual([]);
      yield* service.saveTyped;

      yield* onlineRepository({
        disk: deviceDisk(disk.records()),
        sends: true,
        zotero,
      });
      yield* TestClock.adjust("5 seconds");

      const items = [...zotero.library.items.values()];
      expect(
        items.filter(({ data }) => data.annotationComment === "Typed words"),
      ).toMatchObject([{ data: { annotationType: type } }]);
    }),
);

it.each(KINDS)(
  "closes the field of a %s and keeps its words when editing stopped while the user typed",
  async (kind) => {
    await using open = await WRITING[kind].write();
    update(open.surface, ingestCapability(STOPPED, NOW));

    open.escape();
    await open.settled();

    expect(open.shown()).toBeNull();
    expect(open.stored).toMatchObject([{ comment: "Typed words" }]);
    expect(open.reportCreateFailure).not.toHaveBeenCalled();
    expect(open.commentClosed).toHaveBeenCalledExactlyOnceWith(
      open.stored[0]!.key,
    );
  },
);

it("says why when the device does not store a Text Draft, and keeps the text on the page", async () => {
  await using open = await notStored();

  expect(open.drafts).toHaveLength(1);
  expect(open.reportCreateFailure.mock.calls).toMatchObject([
    [{ mayHaveArrived: false, kept: true }],
  ]);
  expect(typedOnPage(open)).toBe("Typed");
});

it("saves a kept Text Draft again only once the user types in it, not for a press or a selection elsewhere", async () => {
  await using open = await notStored();

  open.pointer("pointerdown", [400, 500]);
  open.pointer("pointerup", [400, 500]);
  open.selection.select("PUPR5FG5");
  open.selection.select(null);
  await open.settled();
  expect(open.drafts).toHaveLength(1);
  expect(typedOnPage(open)).toBe("Typed");

  open.creation.typeDraft("Typed again");
  open.key("Escape");
  await open.settled();
  expect(open.stored).toMatchObject([{ comment: "Typed again" }]);
  expect(open.drafts).toHaveLength(2);
});

it("says why a Text Draft finished after editing lapsed was not created, and keeps its text on the page", async () => {
  await using open = await toolReader("text");

  typeDraft(open, "Typed");
  update(open.surface, ingestCapability(STOPPED, NOW));
  open.key("Escape");
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(open.reportCreateFailure.mock.calls).toMatchObject([
    [{ reason: blockedReason(STOPPED, NOW), mayHaveArrived: false }],
  ]);
  expect(open.gestures.reportBlockedGesture).not.toHaveBeenCalled();
  expect(typedOnPage(open)).toBe("Typed");
});

it("keeps a Text Draft on the page when no document stands to save it to", async () => {
  await using open = await toolReader("text", undefined, {
    structure: () => null,
  });

  typeDraft(open, "Typed");
  open.key("Escape");
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(typedOnPage(open)).toBe("Typed");
});

it("shows a Text Draft again that the device did not store while another annotation is selected, once that one is left", async () => {
  await using open = await toolReader("text");
  const refuse = open.disk.holdNextWrite();
  typeDraft(open, "Typed");
  open.key("Escape");
  open.selection.select("PUPR5FG5");
  refuse();
  await open.settled();
  expect([...open.selection.selected]).toEqual(["PUPR5FG5"]);

  open.selection.select(null);

  expect(typedOnPage(open)).toBe("Typed");
});

it("saves the Text Draft in typing when the view selects another annotation, as an undo does", async () => {
  await using open = await toolReader("text");
  typeDraft(open, "Typed");

  open.selection.select("PUPR5FG5", { popup: false });
  await open.settled();

  expect(open.stored).toMatchObject([{ comment: "Typed" }]);
  expect([...open.selection.selected]).toEqual(["PUPR5FG5"]);
});

it("leaves the Text Draft in typing open when an annotation made before it is revealed", async () => {
  await using open = await toolReader("text");
  typeDraft(open, "Typed");

  open.selection.reveal("PUPR5FG5");
  await open.settled();

  expect(typedOnPage(open)).toBe("Typed");
  expect(open.drafts).toEqual([]);
});

it.each([
  { typed: "Typed", saved: ["Typed"], stays: false },
  { typed: "", saved: [], stays: true },
])(
  'saves a Text Draft with the text "$typed" as $saved when a phone hides the app',
  async ({ typed, saved, stays }) => {
    setMockPlatform({ isMobile: true });
    await using open = await toolReader("text");
    typeDraft(open, typed);

    showApp(true);
    await open.settled();

    expect(open.drafts.map(({ comment }) => comment)).toEqual(saved);
    expect(selectTextDraft(current(open.surface)) !== null).toBe(stays);
  },
);

async function typeWhileACommentIsRefused(open: Reader, text: string) {
  await open.selectText();
  typeComment(open, "worth quoting");
  const refuse = open.disk.holdNextWrite();
  update(open.surface, arm("text"));
  typeDraft(
    {
      creation: open.creation,
      pointer: pointerOn(open.pageEl, open.containerEl),
    },
    text,
  );
  refuse();
  await vi.waitFor(() => expect(open.reportCreateFailure).toHaveBeenCalled());
}

const savedIn = (open: Reader) =>
  open.drafts.map(({ type, comment }) => `${type}: ${comment}`);

it("shows the refused comment, and saves it no second time, once the Text Draft typed over it is saved", async () => {
  await using open = await reader();
  await typeWhileACommentIsRefused(open, "page text");

  open.press("Escape");
  await open.settled();

  expect(typedIn(open)).toBe("worth quoting");
  expect(savedIn(open)).toEqual([
    "highlight: worth quoting",
    "text: page text",
  ]);
});

it.each([
  { surface: "Obsidian's reader", readerSelection: undefined },
  { surface: "ZotLit Reader", readerSelection: readerSelection() },
])(
  "shows the refused comment, and saves it no second time, when a tap in $surface closes an empty Text Draft",
  async (options) => {
    await using open = await reader(options);
    await typeWhileACommentIsRefused(open, "");

    const at = { clientX: 400, clientY: 500 };
    open.creation.press(new PointerEvent("pointerdown", at));
    open.creation.settle(new PointerEvent("pointerup", at));
    await open.settled();

    expect(typedIn(open)).toBe("worth quoting");
    expect(savedIn(open)).toEqual(["highlight: worth quoting"]);
  },
);

it("saves the refused comment and the Text Draft typed over it when the view closes", async () => {
  await using open = await reader();
  await typeWhileACommentIsRefused(open, "page text");

  open.close();
  await open.settled();

  expect(savedIn(open).slice(1).toSorted()).toEqual([
    "highlight: worth quoting",
    "text: page text",
  ]);
});

it("saves a refused comment that waits behind an empty Text Draft when a phone hides the app", async () => {
  setMockPlatform({ isMobile: true });
  await using open = await reader();
  await typeWhileACommentIsRefused(open, "");

  showApp(true);
  await open.settled();

  expect(savedIn(open)).toEqual([
    "highlight: worth quoting",
    "highlight: worth quoting",
  ]);
});

it("creates a Text Draft finished as the view closes, from the page it read at the click", async () => {
  const document_ = closingDocument();
  await using open = await toolReader("text", undefined, {
    structure: document_.structure,
  });
  const { text: color } = current(open.surface).colors;
  {
    using _closing = open;
    typeDraft(open, "Typed");
    await document_.read();
    document_.close();
  }
  await open.settled();

  expect(open.reportCreateFailure).not.toHaveBeenCalled();
  expect(open.drafts).toEqual([
    {
      type: "text",
      color,
      comment: "Typed",
      pageLabel: "1",
      sortIndex: stringMatching(/^00000\|/),
      position: {
        pageIndex: 0,
        fontSize: 14,
        rotation: 0,
        rects: [expect.any(Array)],
      },
    },
  ]);
  const [box] = (open.drafts[0]!.position as TextPosition).rects;
  expect(box![2]! - box![0]!).toBeCloseTo(40, 2);
});

it("creates a Text Draft the view closes on before the Page Label pass ends, with the page's own number", async () => {
  const structure = new PdfTextStructure({
    numPages: 1,
    getViewBox: async () => [0, 0, 612, 792],
    getChars: async () => [],
    getCatalogPageLabels: () => new Promise(() => {}),
  });
  await using open = await toolReader("text", undefined, {
    structure: () => structure,
  });
  {
    using _closing = open;
    typeDraft(open, "Typed");
    await structure.page(0);
  }
  structure.close();
  await open.settled();

  expect(open.reportCreateFailure).not.toHaveBeenCalled();
  expect(open.drafts).toMatchObject([
    { type: "text", comment: "Typed", pageLabel: "1" },
  ]);
});

it("stops an image create waiting for PDF geometry when its view closes", async () => {
  await using open = await imageReader();
  const read = Promise.withResolvers<string>();
  open.structure.sortIndex.mockReturnValueOnce(read.promise);
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointermove", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  expect(open.structure.sortIndex).toHaveBeenCalledOnce();

  open[Symbol.dispose]();
  read.resolve("00000|000100|00100");
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(open.reportCreateFailure).not.toHaveBeenCalled();
});

it("waits for a create that the device still writes when its view closes, and says why it failed", async () => {
  await using open = await imageReader();
  const refuse = open.disk.holdNextWrite();
  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointermove", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await vi.waitFor(() => expect(open.drafts).toHaveLength(1));

  open[Symbol.dispose]();
  refuse();
  await open.settled();

  expect(open.reportCreateFailure.mock.calls).toHaveLength(1);
});

it("says a create's outcome is unknown when its PDF geometry read fails", async () => {
  await using open = await imageReader();
  open.structure.sortIndex.mockRejectedValueOnce(
    new Error("Worker was destroyed"),
  );

  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointermove", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(open.reportCreateFailure.mock.calls).toHaveLength(1);
});

it("says nothing of a create that landed when what follows it fails, and logs it", async () => {
  using logs = captureLogRecords();
  const colors: ToolColorStore = {
    ...toolColors(),
    use: () => {
      throw new Error("The recent colours were not kept");
    },
  };
  await using open = await imageReader(undefined, { colors });

  open.pointer("pointerdown", [100, 100]);
  open.pointer("pointermove", [200, 200]);
  open.pointer("pointerup", [200, 200]);
  await open.settled();

  expect(open.drafts).toHaveLength(1);
  expect(open.reportCreateFailure).not.toHaveBeenCalled();
  expect(logs.records).toContainEqual(
    expect.objectContaining({
      level: "warning",
      category: ["zotlit", "obsidian", "pdf-annotation-editor"],
      rawMessage: "An Annotation create did not finish",
      properties: {
        type: "image",
        error: new Error("The recent colours were not kept"),
      },
    }),
  );
});

it("annotates the text that the reader selected itself, and clears that selection", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  expect(selection.barHidden).toBe(true);

  const quote = onPage(0, "Scientific visualization");
  selection.select({ text: quote.text, pages: [quote] });
  await open.settled();
  open.creation.press(
    new PointerEvent("pointerdown", { clientX: 100, clientY: 100 }),
  );
  document.dispatchEvent(new Event("selectionchange"));
  expect(open.popup()).not.toBeNull();

  open.press("h");
  await open.settled();

  expect(open.drafts).toEqual([
    expect.objectContaining({
      type: "highlight",
      text: "Scientific visualization",
      position: { pageIndex: 0, rects: quote.rects },
    }),
  ]);
  expect(selection.get()).toBeNull();
});

const line = (y: number) =>
  [60, PAGE_HEIGHT - (y + 9) / SCALE, 300, PAGE_HEIGHT - y / SCALE] as const;

const selectionAnchor = (open: Reader): Required<PopupAnchor> => {
  const { x, y, selection } = open.creation.anchor()!;
  return { x, y, selection: selection! };
};

it.each([
  { place: "under the text", from: 300, to: 320, end: 700 },
  { place: "above the last lines", from: 300, to: 320, end: 420 },
  { place: "close under the text of a low view", from: 100, to: 110, end: 200 },
  { place: "close above the text of a low view", from: 90, to: 100, end: 130 },
  { place: "above a line under the free space", from: 290, to: 300, end: 220 },
  { place: "between two far ends", from: 40, to: 320, end: 420 },
])(
  "finds a place for the popup $place, clear of both selection handles",
  async ({ from, to, end }) => {
    const handle = 44;
    const height = 40;
    const selection = readerSelection();
    await using open = await reader({ readerSelection: selection });
    const text = "two lines";
    const rects = [line(from), line(to - 9)];

    selection.select({ text, pages: [{ pageIndex: 0, text, rects }] });
    await open.settled();

    const place = topAroundText(selectionAnchor(open), height, {
      top: 0,
      bottom: end,
    });
    const covers = (a: number, b: number) => place < b && place + height > a;
    expect({
      startHandle: covers(from - handle, from),
      endHandle: covers(to, to + handle),
      inView: place >= 0 && place + height <= end,
    }).toEqual({ startHandle: false, endHandle: false, inView: true });
  },
);

it("covers a selection handle and not the text when the keyboard leaves no room for both", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const text = "a line";
  selection.select({
    text,
    pages: [{ pageIndex: 0, text, rects: [line(201)] }],
  });
  await open.settled();

  const place = topAroundText(selectionAnchor(open), 150, {
    top: 36,
    bottom: 394,
  });
  expect(place).toBeGreaterThanOrEqual(210);
  expect(place + 150).toBeLessThanOrEqual(394);
});

it("keeps the popup clear of a selection end on the next page", async () => {
  const selection = readerSelection();
  await using open = await reader({
    readerSelection: selection,
    nextPageTop: 360,
  });
  const page = (pageIndex: number, y: number) => ({
    pageIndex,
    text: "a line",
    rects: [line(y)],
  });

  selection.select({ text: "two lines", pages: [page(0, 300), page(1, 40)] });
  await open.settled();

  const place = topAroundText(selectionAnchor(open), 40, {
    top: 0,
    bottom: 460,
  });
  expect(place + 40).toBeLessThanOrEqual(300 - 44);
});

it.each<{
  draft: string;
  write: (open: Reader) => void;
  comment: string;
  inField?: string;
}>([
  { draft: "no comment", write: () => undefined, comment: "" },
  {
    draft: "a comment in the open field",
    write: (open) => typeComment(open, "worth quoting"),
    comment: "worth quoting",
    inField: "worth quoting",
  },
  {
    draft: "a hidden comment",
    write: (open) => {
      typeComment(open, "worth quoting");
      pressIcon(open, "comment");
    },
    comment: "worth quoting",
  },
])(
  "makes one highlight, on the text last chosen, when a finger moves an end of a selection with $draft",
  async ({ write, comment, inField }) => {
    const selection = readerSelection();
    await using open = await reader({ readerSelection: selection });
    const select = async (text: string) => {
      selection.select({ text, pages: [onPage(0, text)] });
      await open.settled();
    };
    await select("Scientific");
    write(open);

    selection.select("adjusting");
    const whileMoving = open.popup();
    await select("Scientific visualization");
    const typed = typedIn(open);
    open.press("u");
    await open.settled();

    expect(whileMoving).toBeNull();
    expect(typed).toBe(inField);
    expect(
      open.drafts.map(({ type, text, comment }) => ({ type, text, comment })),
    ).toEqual([
      { type: "underline", text: "Scientific visualization", comment },
    ]);
  },
);

it("saves the typed comment when the view closes while a finger moves an end of the selection", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const quote = onPage(0, "Scientific visualization");
  selection.select({ text: quote.text, pages: [quote] });
  await open.settled();
  typeComment(open, "worth quoting");

  selection.select("adjusting");
  open.close();
  await open.settled();

  expect(open.drafts).toMatchObject([
    { text: quote.text, comment: "worth quoting" },
  ]);
});

it.each<
  [
    string,
    (open: Reader, selection: ReturnType<typeof readerSelection>) => void,
  ]
>([
  ["the text leaves the view with the keyboard closed", scrollAway],
  [
    "a finger taps the page or selects other text",
    (_, selection) => selection.select(null),
  ],
])("saves the comment typed on a phone when %s", async (_, closePopup) => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const quote = onPage(0, "Scientific visualization");
  selection.select({ text: quote.text, pages: [quote] });
  await open.settled();
  typeComment(open, "worth quoting");

  closePopup(open, selection);
  await open.settled();

  expect(open.drafts).toMatchObject([
    { text: quote.text, comment: "worth quoting" },
  ]);
  expect(selection.get()).toBeNull();
});

it("saves a comment that came back after a refusal, on the same tool and color, when a finger taps the page", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const quote = onPage(0, "Scientific visualization");
  selection.select({ text: quote.text, pages: [quote] });
  await open.settled();
  typeComment(open, "worth quoting");
  open.disk.refuseNextWrite();
  pressIcon(open, "underline");
  selection.select(null);
  await open.settled();
  expect(typedIn(open)).toBe("worth quoting");

  const at = { clientX: 100, clientY: 100 };
  open.creation.press(new PointerEvent("pointerdown", at));
  open.creation.settle(new PointerEvent("pointerup", at));
  await open.settled();

  expect(open.stored).toMatchObject([
    {
      type: "underline",
      comment: "worth quoting",
    },
  ]);
  expect(open.popup()).toBeNull();
});

it("keeps what is typed while the save of the comment is out as it was sent, and closes the popup also after a press in it", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");
  const answer = open.disk.holdWrites();

  pressIcon(open, "highlight");
  const saving = commentView(open.popup()!)!.state.readOnly;
  const inPopup = open.popup()!;
  inPopup.addEventListener("pointerdown", (event) =>
    open.creation.press(event),
  );
  inPopup.dispatchEvent(new PointerEvent("pointerdown"));
  answer();
  await open.settled();

  expect(saving).toBe(true);
  expect(current(open.surface).floating).toMatchObject({
    kind: "selected",
    key: open.stored[0]!.key,
  });
});

it("saves the comment when the view closes just after a tool is pressed", async () => {
  await using open = await reader();
  await open.selectText();
  typeComment(open, "worth quoting");

  pressIcon(open, "underline");
  open.close();
  await open.settled();

  expect(open.drafts).toMatchObject([
    { type: "underline", comment: "worth quoting" },
  ]);
});

async function refusedBehindAnother(
  open: Reader,
  selection: ReturnType<typeof readerSelection>,
): Promise<void> {
  const select = (text: string) =>
    selection.select({ text, pages: [onPage(0, text)] });
  select("Scientific");
  await open.settled();
  typeComment(open, "first");
  const refuse = open.disk.holdNextWrite();
  selection.select(null);
  select("visualization");
  await vi.waitFor(() => expect(open.popup()).not.toBeNull());
  typeComment(open, "second");
  refuse();
  await open.settled();
}

it("shows and saves the refused comment on its own text when it takes the place of another comment", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  await refusedBehindAnother(open, selection);

  selection.select(null);
  await open.settled();
  const shown = typedIn(open);
  const editor = commentView(open.popup()!)!;
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: "!" } });
  pressIcon(open, "highlight");
  await open.settled();

  expect(shown).toBe("first");
  expect(open.stored.map(({ comment }) => comment).toSorted()).toEqual([
    "first!",
    "second",
  ]);
});

it("saves one comment for one tap, and shows the refused one that waited", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  await refusedBehindAnother(open, selection);
  const before = open.drafts.length;

  const at = { clientX: 100, clientY: 100 };
  open.creation.press(new PointerEvent("pointerdown", at));
  selection.select(null);
  open.creation.settle(new PointerEvent("pointerup", at));
  await open.settled();

  expect(open.drafts.slice(before)).toMatchObject([{ comment: "second" }]);
  expect(typedIn(open)).toBe("first");
});

it("says why at the close when a refused comment waits behind a save and editing is off", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  await refusedBehindAnother(open, selection);
  const answer = open.disk.holdWrites();
  pressIcon(open, "highlight");
  update(open.surface, ingestCapability(LAPSED, NOW));
  open.reportCreateFailure.mockClear();

  open.close();
  answer();
  await open.settled();

  expect(open.reportCreateFailure.mock.calls).toEqual([
    [{ reason: blockedReason(LAPSED, NOW), mayHaveArrived: false, kept: true }],
  ]);
});

it("makes no second highlight when a finger touches a selection end while the first saves with a tool armed", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const quote = onPage(0, "Scientific visualization");
  const select = () => selection.select({ text: quote.text, pages: [quote] });
  select();
  await open.settled();
  typeComment(open, "worth quoting");
  update(open.surface, arm("underline"));
  const answer = open.disk.holdWrites();
  pressIcon(open, "underline");

  selection.select("adjusting");
  select();
  answer();
  await open.settled();

  expect(open.drafts).toMatchObject([{ comment: "worth quoting" }]);
  expect(open.popup()).not.toBeNull();
});

it("keeps the reader's selection with no comment while its text is out of view", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });
  const quote = onPage(0, "Scientific visualization");
  selection.select({ text: quote.text, pages: [quote] });
  await open.settled();

  scrollAway(open);
  expect(open.popup()).toBeNull();
  scrollBack(open);

  expect(open.popup()).not.toBeNull();
  expect(open.drafts).toEqual([]);
});

it("keeps the first two pages of a longer selection of the reader, and says so", async () => {
  const selection = readerSelection();
  await using open = await reader({ readerSelection: selection });

  selection.select({
    text: "one two three",
    pages: [onPage(0, "one"), onPage(1, "two"), onPage(2, "three")],
  });
  await open.settled();
  const shown = selection.get();
  open.press("h");
  await open.settled();

  expect(open.notices).toHaveLength(1);
  expect(shown).toMatchObject({ text: "one two" });
  expect(open.drafts.map(({ text }) => text)).toEqual(["one two"]);
});
