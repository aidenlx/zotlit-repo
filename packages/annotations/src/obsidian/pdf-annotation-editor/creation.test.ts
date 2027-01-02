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
import type { PdfPageSource } from "@zotlit/pdf-structure";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { SelectedText } from "@zotlit/reader-api";
import { stringMatching } from "@zotlit/shared/__fixtures__/matchers";

import { POPUP_ROOM, saveShortcutHint } from "./creation.ts";
import { current, setToolColor, update } from "./reader-surface-model.ts";
import {
  ingestCapability,
  selectGroup,
  selectMark,
  selectTextDraft,
} from "./reader-surface-state.ts";
import type { OverlayPageView } from "./render.ts";
import type { ToolColorStore } from "./tools.ts";

import {
  DRAFT,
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
  readerTextSelection,
  toolColors,
  viewport,
} from "#__fixtures__/pdf-annotation-editor.ts";
import {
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

function clientBox([x1, y1, x2, y2]: readonly number[]) {
  return {
    left: x1! * SCALE,
    top: (PAGE_HEIGHT - y2!) * SCALE,
    right: x2! * SCALE,
    bottom: (PAGE_HEIGHT - y1!) * SCALE,
  };
}

function commentView(popup: HTMLElement): EditorView | null {
  const dom = popup.querySelector<HTMLElement>(".cm-editor");
  return dom && EditorView.findFromDOM(dom);
}

const noticeTexts = (notices: readonly { messages: NoticeMessage[] }[]) =>
  notices.map(({ messages }) => noticeText(messages[0]!));

async function reader(
  options: {
    capability?: EditingCapability;
    currentPage?: () => number | null;
    pagesEl?: () => HTMLElement | null;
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
  const selection = readerTextSelection();
  const structure = {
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
  const reader = await readerOverZotero(stack, {
    containerEl,
    page: viewOf(pageEl),
    records: [
      annotation("PUPR5FG5", "highlight", {
        pageIndex: 0,
        rects: [[265.833, 611.202, 374.503, 620.019]],
      }),
    ],
    capability: options.capability,
    structure: () => (closed ? null : (structure as never)),
    ...(options.currentPage && { currentPage: options.currentPage }),
    ...(options.pagesEl && { pagesEl: options.pagesEl }),
    readerSelection: selection,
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
    selection,
    revealed,
    revealedWith: reader.revealedWith,
    structure,
    take: reader.take,
    async comment(words: SelectedText = QUOTED) {
      creation.commentOnWords(words);
      await reader.settled();
    },
    pressEmpty() {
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

const onPage = (pageIndex: number, text: string) => ({
  pageIndex,
  rects: QUOTE.map((rect) => [...rect] as const),
  text,
});

const QUOTED: SelectedText = {
  text: "Scientific visualization",
  pages: [onPage(0, "Scientific visualization")],
};

const wordsAt = (
  rects: readonly (readonly [number, number, number, number])[],
): SelectedText => ({
  text: "lines",
  pages: [{ ...onPage(0, "lines"), rects }],
});

const YELLOW = { type: "highlight", color: "#ffd400" } as const;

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

it("marks the words in the pressed color, opens nothing, and keeps the color for the next mark", async () => {
  await using open = await reader();

  const mark = open.creation.markWords(QUOTED, {
    type: "highlight",
    color: "#5fb236",
  });
  await open.settled();

  expect(await mark).not.toBeNull();
  expect(open.drafts).toEqual([
    expect.objectContaining({
      type: "highlight",
      color: "#5fb236",
      text: QUOTED.text,
      position: { pageIndex: 0, rects: QUOTED.pages[0]!.rects },
    }),
  ]);
  expect(open.popup()).toBeNull();
  expect(open.revealed).toEqual([]);
  expect(current(open.surface).colors.highlight).toBe("#5fb236");
});

it("keeps the changed color of the mark that was just made for the next one, and opens its comment", async () => {
  await using open = await reader();
  const making = open.creation.markWords(QUOTED, YELLOW);
  await open.settled();
  const mark = (await making)!;

  void mark.recolor({ value: "#2ea8e5", name: "Blue" });
  void mark.comment();

  expect(current(open.surface).colors.highlight).toBe("#2ea8e5");
  expect(open.revealedWith).toEqual([{ commenting: true }]);
});

it("makes no mark while the library is read-only", async () => {
  await using open = await reader({
    capability: { kind: "read-only", reason: "zotero-unavailable" },
  });

  expect(await open.creation.markWords(QUOTED, YELLOW)).toBeNull();
  await open.settled();
  expect(open.drafts).toEqual([]);
});

it("marks the first two pages of longer words, and says so", async () => {
  await using open = await reader();
  const [one, two, three] = ["one", "two", "three"].map((text, at) =>
    onPage(at, text),
  ) as [
    ReturnType<typeof onPage>,
    ReturnType<typeof onPage>,
    ReturnType<typeof onPage>,
  ];

  void open.creation.markWords(
    { text: "one two three", pages: [one, two, three] },
    YELLOW,
  );
  await open.settled();

  expect(open.notices).toHaveLength(1);
  expect(open.drafts).toEqual([
    expect.objectContaining({
      text: "one two",
      position: { pageIndex: 0, rects: one.rects, nextPageRects: two.rects },
    }),
  ]);
});

it("chooses the text of the page in view on Ctrl+A", async () => {
  await using open = await reader();

  const event = open.key({ key: "a", ctrlKey: true });

  expect(event.defaultPrevented).toBe(true);
  expect(open.selection.pagesChosen).toEqual([0]);
});

it.each<[string, Parameters<typeof reader>[0], (open: Reader) => void]>([
  ["the page has no text", {}, ({ textLayer }) => textLayer.empty()],
  [
    "the page in view has no view yet",
    { currentPage: () => 4 },
    ({ containerEl }) => {
      containerEl.getBoundingClientRect = () =>
        DOMRect.fromRect({
          x: 0,
          y: PAGE_BOX.bottom + 10,
          width: PAGE_BOX.width,
          height: 600,
        });
    },
  ],
  ["its text layer is not drawn", {}, ({ textLayer }) => textLayer.remove()],
])("says why on Ctrl+A when %s", async (_, options, prepare) => {
  await using open = await reader(options);
  prepare(open);

  open.key({ key: "a", ctrlKey: true });
  await open.settled();

  expect(open.selection.pagesChosen).toEqual([]);
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("anchors the popup under the lowest line in view of a selection taller than the view", async () => {
  const lines = Array.from(
    { length: 20 },
    (_, index) => [60, 740 - index * 30, 300, 750 - index * 30] as const,
  );
  await using open = await reader();
  const half = PAGE_BOX.height / 2;
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: half });

  await open.comment(wordsAt(lines));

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
    pagesEl: () => scroller,
  });

  await open.comment(wordsAt(lines));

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
  await using open = await reader();
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: half });

  await open.comment(wordsAt(lines));

  expect(open.popup()).not.toBeNull();
  expect(open.creation.anchor()!.y + POPUP_ROOM).toBeLessThanOrEqual(half + 10);
});

it("opens the popup under a line whose bottom the scroller's edge cuts by a few pixels", async () => {
  const line = [QUOTE[0]];
  await using open = await reader();
  const { bottom } = clientBox(QUOTE[0]);
  open.containerEl.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: PAGE_BOX.width, height: bottom - 3 });

  await open.comment(wordsAt(line));

  expect(open.popup()).not.toBeNull();
  expect(open.notices).toEqual([]);
  expect(open.creation.anchor()?.y).toBe(bottom - 3);
});

it("saves the comment with the create from the sheet's commit, named for the mark", async () => {
  await using open = await reader();
  await open.comment();

  const editor = commentView(open.popup()!)!;
  editor.dispatch({ changes: { from: 0, insert: "worth quoting" } });
  const commit = open
    .popup()!
    .querySelector<HTMLButtonElement>("button.mod-cta")!;

  commit.click();
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
});

const OUT_OF_VIEW = domRect({ ...PAGE_BOX, top: -5000, bottom: -3000 });

type Reader = Awaited<ReturnType<typeof reader>>;

function typeComment(open: Reader, text: string) {
  open.creation.commentOnWords(QUOTED);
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
  ["a drawing tool is taken", (open) => open.take("ink")],
  ["the view closes", (open) => open.close()],
])(
  "saves the highlight with the typed comment when %s",
  async (_, closePopup) => {
    await using open = await reader();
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
      typeComment(open, "worth quoting");

      closePopup(open);
      yield* Effect.promise(async () => open.settled());

      expect(online.disk.records()).toMatchObject([
        { wish: { changes: { comment: { to: "worth quoting" } } } },
      ]);
      expect(open.reportCreateFailure).not.toHaveBeenCalled();
    }),
);

it.each<[string, (open: Reader) => void]>([
  ["other text is chosen", (open) => open.selection.select(QUOTED)],
  ["an end of other text moves", (open) => open.selection.select("adjusting")],
  [
    "a comment on other text starts",
    (open) => open.creation.commentOnWords(QUOTED),
  ],
])("saves the typed comment on its own text when %s", async (_, choose) => {
  await using open = await reader();
  typeComment(open, "worth quoting");

  choose(open);
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
  expect(typedIn(open)).not.toBe("worth quoting");
});

it("keeps the field when the reader lets its words go, and closes it empty when the text leaves the view", async () => {
  await using open = await reader();
  await open.comment();
  open.selection.select(null);
  expect(open.popup()).not.toBeNull();

  scrollAway(open);
  scrollBack(open);

  expect(open.popup()).toBeNull();
  expect(open.drafts).toEqual([]);
});

it.each([
  { to: [100, 100], shown: false },
  { to: [100, 160], shown: true },
] as const)(
  "closes the field for a tap beside it and not for a scroll: shown $shown",
  async ({ to, shown }) => {
    await using open = await reader();
    await open.comment();

    const touch = (type: string, [clientX, clientY]: readonly number[]) =>
      new PointerEvent(type, { pointerType: "touch", clientX, clientY });
    open.creation.press(touch("pointerdown", [100, 100]));
    open.creation.settle(touch("pointerup", to));

    expect(open.popup() !== null).toBe(shown);
  },
);

const escapeField = (open: Reader) =>
  commentView(open.popup()!)!.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

it("saves the typed comment on Escape in its field, and gives the keys back to the reader", async () => {
  await using open = await reader();
  typeComment(open, "worth quoting");

  escapeField(open);
  expect(open.popup()).toBeNull();
  expect(open.focusReader).toHaveBeenCalledOnce();
  await open.settled();

  expect(open.stored.map(({ comment }) => comment)).toEqual(["worth quoting"]);
  expect(open.drafts).toHaveLength(1);
});

it("saves a typed comment one time when its save button is pressed and the text then leaves the view", async () => {
  await using open = await reader();
  typeComment(open, "worth quoting");

  open.popup()!.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
  scrollAway(open);
  await open.settled();

  expect(open.drafts.map(({ comment }) => comment)).toEqual(["worth quoting"]);
});

it("commits a released selection at once while a tool is armed", async () => {
  await using open = await reader();

  open.take("underline");
  open.selection.select("adjusting");
  open.selection.select(QUOTED);
  await open.settled();

  expect(open.drafts.map(({ type }) => type)).toEqual(["underline"]);
  expect(current(open.surface).floating).toMatchObject({
    kind: "selected",
    key: open.stored[0]!.key,
  });
  expect(open.selection.get()).toBeNull();
});

it("says why when a tool is armed and the page cannot place the words", async () => {
  await using open = await reader();

  open.take("underline");
  open.selection.select({ text: "Scientific", pages: [] });
  await open.settled();

  expect(open.drafts).toEqual([]);
  expect(noticeTexts(open.notices)).toHaveLength(1);
});

it("keeps the comment sheet and its text through capability announcements", async () => {
  await using open = await reader();
  await open.comment();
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
  open.take("underline");
  open.selection.select(QUOTED);
  await vi.waitFor(() => expect(open.sorted).toHaveLength(1));

  open.selection.select(QUOTED);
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
    stubService<Selection>("Selection", {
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
  surfaces.take("image");

  const pointer = pointerOn(page.div, containerEl);
  return {
    ...surfaces,
    containerEl,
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
  open.take(tool);
  return open;
}

it.each(["note", "ink"] as const)(
  "makes one %s for each touch of a finger",
  async (tool) => {
    await using open = await toolReader(tool);

    for (const x of [100, 200, 300]) {
      open.take(tool);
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
    open.take(tool);

    const moved = open.finger({ x: 100, y: 100 }, { x: 300, y: 300 });
    await open.settled();

    expect(moved).toEqual({ scrolled: false, swiped: false });
    expect(open.drafts.map(({ type }) => type)).toEqual([tool]);
  },
);

it("makes a note for a tap whose finger moves a little and then puts its tool down, unless the user took another one, and makes none for a swipe", async () => {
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
  expect(current(open.surface).armed).toBeNull();

  open.take("note");
  open.finger({ x: 300, y: 300 }, { x: 306, y: 300 });
  open.take("ink");
  await open.settled();
  expect(open.drafts).toHaveLength(2);
  expect(current(open.surface).armed).toBe("ink");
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

  ["the tool standing down", (open: ImageReader) => open.take(null)],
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
  surfaces.take("ink");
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
  ["a tool change", (open: ImageReader) => open.take("highlight")],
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
  setToolColor(open.surface, open.colors, {
    tool: "ink",
    color: ANNOTATION_COLORS[4]!,
  });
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

  open.take("image");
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
  erase: () => void;
  shown: () => string | null;
}

const READ_FROM_PAGE = expect.stringMatching(/^00000\|000[1-9]/) as string;
const KINDS = ["comment", "text annotation"] as const;
const OTHER_MARK = { ...DRAFT, comment: "Another mark" };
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
      typeComment(open, "Typed words");
      return Object.assign(open, {
        escape: () => escapeField(open),
        erase: () => {
          const field = commentView(open.popup()!)!;
          field.dispatch({
            changes: { from: 0, to: field.state.doc.length },
          });
        },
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
        erase: () => open.creation.typeDraft(""),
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
      yield* service.createAnnotation("RGRPDF24", OTHER_MARK);
      yield* Effect.promise(() => open.adjustRepositoryClock("5 seconds"));
      expect(zotero.added()).toMatchObject([{ comment: "Another mark" }]);
      yield* service.saveTyped;

      const stack = yield* scopedStack;
      const after = yield* Effect.promise(() =>
        writable(stack, zotero.answers, { disk: deviceDisk(disk.records()) }),
      );
      yield* after.arrived;

      expect(zotero.added()).toMatchObject([
        { comment: "Another mark" },
        { type, comment: "Typed words", sortIndex: READ_FROM_PAGE },
      ]);
    }),
);

effectIt.effect.each(KINDS)(
  "stores no %s once the user erased its words",
  (kind) =>
    Effect.gen(function* () {
      const open = yield* Effect.acquireDisposable(
        Effect.promise(() => WRITING[kind].write()),
      );
      yield* open.service.saveTyped;
      expect(open.stored).toHaveLength(1);

      open.erase();
      yield* open.service.saveTyped;

      expect(open.stored).toEqual([]);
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
      const comments = () =>
        [...zotero.library.items.values()].map(
          ({ data }) => data.annotationComment,
        );
      yield* Effect.acquireDisposable(Effect.promise(() => write(service)));
      yield* service.createAnnotation("RGRPDF24", OTHER_MARK);
      yield* TestClock.adjust("5 seconds");
      expect(comments()).toContain("Another mark");
      expect(comments()).not.toContain("Typed words");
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
      ).toMatchObject([
        { data: { annotationType: type, annotationSortIndex: READ_FROM_PAGE } },
      ]);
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

it("saves the Text Draft in typing when the view selects another annotation, as an undo does", async () => {
  await using open = await toolReader("text");
  typeDraft(open, "Typed");

  open.selection.select("PUPR5FG5", { popup: false });
  await open.settled();

  expect(open.stored).toMatchObject([{ comment: "Typed" }]);
  expect([...open.selection.selected]).toEqual(["PUPR5FG5"]);
});

it("puts the text tool down for a Text Draft in typing, and leaves the draft open when an annotation made before it is revealed", async () => {
  await using open = await toolReader("text");
  typeDraft(open, "Typed");
  expect(current(open.surface).armed).toBeNull();

  open.selection.reveal("PUPR5FG5");
  await open.settled();

  expect(typedOnPage(open)).toBe("Typed");
  expect(open.drafts).toEqual([]);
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

it("keeps what is typed while the save of the comment is out as it was sent, and closes the popup also after a press in it", async () => {
  await using open = await reader();
  typeComment(open, "worth quoting");
  const answer = open.disk.holdWrites();

  open.popup()!.querySelector<HTMLButtonElement>("button.mod-cta")!.click();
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
