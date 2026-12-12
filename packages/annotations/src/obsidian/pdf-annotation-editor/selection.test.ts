// @vitest-environment happy-dom

import type { readerSurfaces } from "#__fixtures__/pdf-annotation-editor.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { EditorView } from "@codemirror/view";
import { Effect } from "effect";
import { Keymap } from "obsidian";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import * as confirmation from "@zotlit/obsidian-kit/confirm.ts";
import type { RangeAdjustment, SelectedText } from "@zotlit/pdf-structure";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  libraryReadOnly,
  staleVersionPatch,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import { anyOf, objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { current, update } from "./reader-surface-model.ts";
import {
  ingestCapability,
  selectAdjust,
  selectMarkHandles,
  setCommenting,
} from "./reader-surface-state.ts";
import { geometryFailureMessage } from "./selection.ts";

import { useFakeTimers } from "#__fixtures__/annotation-repository.ts";
import {
  annotation,
  pageView,
  READER_NOW,
  readerOverZotero,
  viewport,
} from "#__fixtures__/pdf-annotation-editor.ts";

const PARAGRAPH = annotation("PARA7777", "highlight", {
  pageIndex: 0,
  rects: [[100, 600, 500, 640]],
});
const WORD = annotation("WRDS2222", "highlight", {
  pageIndex: 0,
  rects: [[200, 610, 240, 630]],
});
const ON_WORD = { x: 220, y: 172 };
const ON_PAGE = { x: 220, y: 400 };

function rect({
  left,
  top,
  width,
  height,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
}) {
  return () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }) as DOMRect;
}

function selectionAnchoredAt(anchorNode: Node): Selection {
  return {
    isCollapsed: false,
    anchorNode,
  } satisfies Partial<Selection> as Selection;
}

async function setup(
  records: readonly AnnotationRecord[] = [PARAGRAPH, WORD],
  capability: EditingCapability = { kind: "writable" },
  {
    external,
    notifier,
    pagesEl,
  }: {
    external?: readonly string[];
    notifier?: ReturnType<typeof testNotifier>;
    pagesEl?: () => HTMLElement | null;
  } = {},
) {
  useFakeTimers();
  const stack = new AsyncDisposableStack();
  const containerEl = document.body.appendChild(document.createElement("div"));
  stack.defer(() => containerEl.remove());
  containerEl.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 500,
  });
  const page = pageView();
  containerEl.append(page.div);
  page.div.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 792,
  });

  const sortIndex = vi.fn(async () => "00000|000012|00517");
  const adjustRange = vi.fn(
    async (_adjustment: RangeAdjustment): Promise<SelectedText | null> => null,
  );
  const reader = await readerOverZotero(stack, {
    containerEl,
    page,
    records,
    capability,
    sortIndex,
    adjustRange,
    external,
    notifier,
    ...(pagesEl && { pagesEl }),
  });

  return {
    ...reader,
    containerEl,
    page,
    sortIndex,
    adjustRange,
    popup() {
      return reader.parent.hoverPopover;
    },
    writes() {
      return reader.requests
        .filter(({ method }) => method !== "GET")
        .map(({ method, url, body }) => ({
          method,
          key: url.pathname.split("/").at(-1),
          body: body === null ? null : (JSON.parse(body) as unknown),
        }));
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

function press(node: HTMLElement, { x, y }: { x: number; y: number }): void {
  node.dispatchEvent(
    new MouseEvent("pointerdown", { clientX: x, clientY: y, bubbles: true }),
  );
}

function commentView(root: HTMLElement): EditorView | null {
  const dom = root.querySelector<HTMLElement>(".cm-editor");
  return dom && EditorView.findFromDOM(dom);
}

type Harness = Awaited<ReturnType<typeof setup>>;

async function settled(h: Harness, annotationKey: string): Promise<void> {
  await vi.waitFor(() =>
    expect(h.repository.mutationFor(annotationKey).kind).not.toBe("pending"),
  );
}

async function reread(h: Harness): Promise<void> {
  const drawn = h.drawn();
  await vi.waitFor(() => expect(h.drawn()).not.toBe(drawn));
}

function click(
  node: HTMLElement,
  at: { x: number; y: number },
  {
    from = at,
    ...init
  }: { from?: { x: number; y: number } } & MouseEventInit = {},
): void {
  press(node, from);
  node.dispatchEvent(
    new MouseEvent("click", {
      clientX: at.x,
      clientY: at.y,
      bubbles: true,
      ...init,
    }),
  );
}

type Keyboard = Pick<ReturnType<typeof readerSurfaces>, "key">;

function key(h: Keyboard, name: string, target?: HTMLElement): void {
  h.key({ key: name }, target);
}

function chord(
  h: Keyboard,
  name: string,
  modifiers: Pick<KeyboardEventInit, "shiftKey" | "altKey" | "metaKey">,
): void {
  h.key({ key: name, ...modifiers });
}

beforeEach(() => {
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: true,
  } as Selection);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("takes the smallest mark under a click, and announces the selection", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD);

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.reported).toEqual([["WRDS2222"]]);
});

it("reads a click against the page inside its border, not the border box", async () => {
  await using h = await setup();
  h.page.div.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 652,
    height: 832,
  });
  Object.defineProperties(h.page.div, {
    clientLeft: { value: 20 },
    clientTop: { value: 20 },
  });

  click(h.page.div, { x: 216, y: 192 });

  expect([...h.selection.selected]).toEqual(["PARA7777"]);
});

it("opens the popup at the bottom centre of the mark, and keeps one popup", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD);

  const opened = h.popup();
  expect(opened?.staticPos).toEqual({ x: 220, y: 182 });

  click(h.page.div, ON_WORD);
  expect(h.popup()).toBe(opened);
  expect(opened?.staticPos).toEqual({ x: 300, y: 192 });
});

it("steps through the stack under one point, and wraps", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["PARA7777"]);
  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});

it("steps the stack forward from the popup's own stepper", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='stack']")!.click();

  expect([...h.selection.selected]).toEqual(["PARA7777"]);
});

it("opens the mark's colours under the popup verb that opened them", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const verb = popup.hoverEl.querySelector<HTMLElement>(
    "[data-zt-verb='color']",
  )!;

  verb.click();

  const menu = Menu.instances.at(-1)!;
  expect(menu.parentEl).toBe(verb);
  expect(menu.items).not.toHaveLength(0);
});

it("leaves a drag across a mark to the browser's own text selection", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD, { from: { x: 200, y: 172 } });

  expect(h.selection.selected.size).toBe(0);
  expect(h.reported).toEqual([]);
});

it("leaves a click that left text selected alone", async () => {
  await using h = await setup();
  vi.mocked(window.getSelection).mockReturnValue(
    selectionAnchoredAt(h.page.div),
  );

  click(h.page.div, ON_WORD);

  expect(h.selection.selected.size).toBe(0);
});

it("stands a selected mark down for a live text selection", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  vi.mocked(window.getSelection).mockReturnValue(
    selectionAnchoredAt(h.page.div),
  );
  document.dispatchEvent(new Event("selectionchange"));

  expect(h.selection.selected.size).toBe(0);
  expect(h.popup()).toBeNull();
});

it("gives a plain click to the PDF's own link, and Alt to the mark beneath", async () => {
  await using h = await setup();
  const link = h.page.div.appendChild(document.createElement("a"));
  link.href = "#page=4";

  click(link, ON_WORD);
  expect(h.selection.selected.size).toBe(0);

  click(link, ON_WORD, { altKey: true });
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});

it("treats a click that reaches no mark as the click-away", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  click(h.page.div, ON_PAGE);

  expect(h.selection.selected.size).toBe(0);
  expect(h.reported).toEqual([["WRDS2222"], []]);
  expect(h.popup()).toBeNull();
});

it("keeps the popup open through the press that retargets it", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const opened = h.popup();

  click(h.page.div, ON_WORD);

  expect(h.popup()).toBe(opened);
  expect([...h.selection.selected]).toEqual(["PARA7777"]);
});

it("stands the selection down on a press outside the reader", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  h.popup();

  press(document.body, { x: 5, y: 5 });

  expect(h.selection.selected.size).toBe(0);
  expect(h.popup()).toBeNull();
});

it("leaves the selection standing for a press on a surface that drives it", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const opened = h.popup();
  const list = document.body.appendChild(document.createElement("div"));
  const card = list.appendChild(document.createElement("div"));
  const release = h.session.addSelectionSurface(list);

  press(card, { x: 700, y: 50 });

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.popup()).toBe(opened);

  release();
  press(card, { x: 700, y: 50 });

  expect(h.selection.selected.size).toBe(0);
  list.remove();
});

it("leaves the selection standing for a press inside the popup", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  press(popup.hoverEl, { x: 220, y: 190 });

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});

it("re-anchors the popup when the page is rendered again", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const opened = h.popup();

  h.page.div.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 1224,
    height: 1584,
  });
  h.sync();

  expect(h.popup()).toBe(opened);
  expect(opened?.staticPos).toEqual({ x: 440, y: 364 });
});

it("hides the popup when the mark scrolls out, and keeps the selection", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  expect(h.popup()).not.toBeNull();

  h.page.div.getBoundingClientRect = rect({
    left: 0,
    top: -800,
    width: 612,
    height: 792,
  });
  h.containerEl.dispatchEvent(new Event("scroll"));

  expect(h.popup()).toBeNull();
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);

  h.page.div.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 792,
  });
  h.containerEl.dispatchEvent(new Event("scroll"));

  expect(h.popup()?.staticPos).toEqual({ x: 220, y: 182 });
});

it("opens no popup for a mark in the strip of the view below the scroller of pages", async () => {
  const scroller = document.body.appendChild(document.createElement("div"));
  scroller.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 150,
  });
  await using h = await setup(undefined, undefined, {
    pagesEl: () => scroller,
  });

  click(h.page.div, ON_WORD);

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.popup()).toBeNull();
});

it("opens the popup of a mark whose bottom the scroller's edge cuts by a few pixels, at that edge", async () => {
  const scroller = document.body.appendChild(document.createElement("div"));
  scroller.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 180,
  });
  await using h = await setup(undefined, undefined, {
    pagesEl: () => scroller,
  });

  click(h.page.div, ON_WORD);

  expect(h.popup()?.staticPos?.y).toBe(180);
});

it("drops a selection whose Annotation the last read retired", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  h.zotero.eraseInZotero("WRDS2222");
  await h.repository.refresh("RGRPDF24");

  await vi.waitFor(() => expect(h.selection.selected.size).toBe(0));
  expect(h.reported).toEqual([["WRDS2222"], []]);
});

it("takes the selection a card sends through the Reader Session", async () => {
  await using h = await setup();

  h.selection.select("PARA7777");

  expect([...h.selection.selected]).toEqual(["PARA7777"]);
  expect(h.reported).toEqual([["PARA7777"]]);
  expect(h.popup()?.staticPos).toEqual({ x: 300, y: 192 });
});

it("leaves Ctrl+C to a text selection in the PDF", async () => {
  await using h = await setup([
    { ...PARAGRAPH, text: "Scientific visualization" },
  ]);
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  h.selection.selectMarks(["PARA7777"]);
  vi.mocked(window.getSelection).mockReturnValue(
    selectionAnchoredAt(h.page.div),
  );

  const event = h.key({ key: "c", ctrlKey: true });

  expect(event.defaultPrevented).toBe(false);
  expect(write).not.toHaveBeenCalled();
});

it("keeps the marks of a group the last read still holds", async () => {
  await using h = await setup();
  h.selection.selectMarks(["PARA7777", "WRDS2222"]);

  h.zotero.eraseInZotero("WRDS2222");
  await h.repository.refresh("RGRPDF24");

  await vi.waitFor(() =>
    expect([...h.selection.selected]).toEqual(["PARA7777"]),
  );
  expect(h.reported.at(-1)).toEqual(["PARA7777"]);
  expect(h.popup()).toBeNull();
});

it("reduces a group to one mark with the arrow keys", async () => {
  await using h = await setup();
  h.selection.selectMarks(["WRDS2222", "PARA7777"]);

  key(h, "ArrowDown");
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.navigated).toEqual(["WRDS2222"]);
});

it("walks reading order with the arrow keys, and brings the reader along", async () => {
  await using h = await setup();

  key(h, "ArrowDown");
  expect([...h.selection.selected]).toEqual(["PARA7777"]);
  key(h, "ArrowDown");
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  key(h, "ArrowUp");
  expect([...h.selection.selected]).toEqual(["PARA7777"]);
  expect(h.navigated).toEqual(["PARA7777", "WRDS2222", "PARA7777"]);
});

it("steps back from the selected mark on Escape before the armed tool", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  key(h, "u");

  key(h, "Escape");
  expect(h.selection.selected.size).toBe(0);
  expect(current(h.surface).armed).toBe("underline");

  key(h, "Escape");
  expect(current(h.surface).armed).toBeNull();
});

it("leaves a modified colour key to whatever else holds it", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  h.containerEl.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "1",
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await settled(h, "WRDS2222");

  expect(h.writes()).toEqual([]);
});

it("leaves every key to a text field it was typed into", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const field = h.containerEl.appendChild(document.createElement("input"));

  key(h, "Escape", field);
  key(h, "3", field);
  await settled(h, "WRDS2222");

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.writes()).toEqual([]);
});

it("hands the reveal verb to the Annotation Card", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='reveal']")!.click();

  expect(h.gestures.revealAnnotation).toHaveBeenCalledWith("WRDS2222");
});

it("deletes from the popup's own verb", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='delete']")!.click();

  await vi.waitFor(() => expect(h.zotero.at("WRDS2222")).toBeNull());
});

it("closes a comment editor when a database switch hides its draft", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  expect(commentView(popup.hoverEl)).not.toBeNull();

  await h.switchDatabase();

  expect(commentView(popup.hoverEl)).toBeNull();
  await settled(h, "WRDS2222");
  expect(h.writes()).toEqual([]);
});

it("keeps a comment editor open when an ordinary draft settles", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;
  editor.dispatch({
    changes: { from: 0, insert: "worth quoting" },
    userEvent: "input.type",
  });

  await h.adjustRepositoryClock("1 second");
  await vi.waitFor(() =>
    expect(h.zotero.at("WRDS2222")?.comment).toBe("worth quoting"),
  );
  await vi.waitFor(() =>
    expect(current(h.surface).commentDrafts.has("WRDS2222")).toBe(false),
  );

  expect(commentView(popup.hoverEl)).toBe(editor);
});

it("says why an edit key cannot run, rather than writing under a block", async () => {
  await using h = await setup([PARAGRAPH, WORD], {
    kind: "read-only",
    reason: "library-read-only",
  });
  click(h.page.div, ON_WORD);

  key(h, "3");
  key(h, "Delete");
  await settled(h, "WRDS2222");

  expect(h.writes()).toEqual([]);
  expect(h.gestures.reportBlockedGesture).toHaveBeenCalledTimes(1);
});

it("leaves nothing behind once the binding disposes it", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  expect(h.popup()).not.toBeNull();

  h.selection[Symbol.dispose]();

  expect(h.parent.hoverPopover).toBeNull();
  click(h.page.div, ON_WORD);
  expect(h.reported).toEqual([["WRDS2222"]]);
});

it("stands the selection down at once when its Annotation is deleted", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  expect(current(h.surface).commentDrafts.has("WRDS2222")).toBe(true);

  h.zotero.eraseInZotero("WRDS2222");
  await h.repository.refresh("RGRPDF24");

  expect(h.selection.selected.size).toBe(0);
  expect(h.popup()).toBeNull();
  expect(h.reported).toEqual([["WRDS2222"], []]);
});

it("takes a draft typed in the Annotation View into the open editor, keeping the caret", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;
  editor.dispatch({
    changes: { from: 0, insert: "worth" },
    selection: { anchor: 2 },
  });

  h.repository.editTextField("comment", "WRDS2222", "worth quoting");

  expect(commentView(popup.hoverEl)).toBe(editor);
  expect(editor.state.doc.toString()).toBe("worth quoting");
  expect(editor.state.selection.main.head).toBe(2);
});

it("keeps the row's nodes through a write on another mark", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const del = () =>
    popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='delete']");
  const drawn = del();
  const release = h.zotero.holdWrites();

  const recolouring = h.repository.patchColor("PARA7777", "#5fb236");
  await reread(h);
  expect(current(h.surface).mutations.get("PARA7777")?.kind).toBe("pending");
  expect(del()).toBe(drawn);

  key(h, "3");
  await vi.waitFor(() =>
    expect(del()?.getAttribute("aria-disabled")).toBe("true"),
  );

  release();
  await recolouring;
  await settled(h, "WRDS2222");
});

it("keeps the row as it stands while a comment write is in flight", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const verbs = () =>
    [...popup.hoverEl.querySelectorAll<HTMLElement>("[data-zt-verb]")].map(
      (el) => [
        el,
        el.getAttribute("aria-label"),
        el.getAttribute("aria-disabled"),
      ],
    );
  h.repository.editTextField("comment", "WRDS2222", "<p>worth citing</p>");
  const drawn = verbs();
  const release = h.zotero.holdWrites();

  const saving = h.repository.submitTextField("comment", "WRDS2222");
  await reread(h);
  expect(current(h.surface).mutations.get("WRDS2222")).toEqual({
    kind: "pending",
    write: "comment",
  });

  expect(verbs()).toEqual(drawn);
  release();
  await saving;
});

it("keeps a pressed verb under the pointer through a write on its mark", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const reveal = () =>
    popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='reveal']");
  const pressed = reveal();
  const release = h.zotero.holdWrites();

  const recolouring = h.repository.patchColor("WRDS2222", "#5fb236");
  await reread(h);
  expect(current(h.surface).mutations.get("WRDS2222")?.kind).toBe("pending");

  expect(reveal()).toBe(pressed);
  release();
  await recolouring;
});

it("keeps the keyboard on a verb through a write on its mark", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const reveal = () =>
    popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='reveal']");
  reveal()!.focus();
  const release = h.zotero.holdWrites();

  const recolouring = h.repository.patchColor("WRDS2222", "#5fb236");
  await reread(h);

  expect(popup.hoverEl.ownerDocument.activeElement).toBe(reveal());
  release();
  await recolouring;
});

it("keeps the colour menu's trigger in the popup through a write on its mark", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='color']")!.click();
  const menu = Menu.instances.at(-1)!;
  const release = h.zotero.holdWrites();

  const recolouring = h.repository.patchColor("WRDS2222", "#5fb236");
  await reread(h);

  expect(menu.parentEl?.isConnected).toBe(true);
  expect(menu.parentEl).toBe(
    popup.hoverEl.querySelector("[data-zt-verb='color']"),
  );
  release();
  await recolouring;
});

const COMMENTED = { ...WORD, comment: "<p>worth quoting</p>" };

function commentText(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>(".zt-annot-comment");
}

function commentField(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>(".zt-annot-comment-field");
}

it("shows the stored comment under the row, and none for a mark without one", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  expect(commentText(popup.hoverEl)?.textContent).toBe("<p>worth quoting</p>");

  h.selection.select("PARA7777");
  expect(commentField(popup.hoverEl)?.textContent).toBe(
    m.annot_view_card_comment_placeholder(),
  );
});

it("puts the caret where the click on the comment landed, and at the end from the keyboard", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const posAtCoords = vi
    .spyOn(EditorView.prototype, "posAtCoords")
    .mockReturnValue(5);

  commentField(popup.hoverEl)!.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      clientX: 12,
      clientY: 34,
      detail: 1,
    }),
  );
  expect(posAtCoords).toHaveBeenCalledWith({ x: 12, y: 34 });
  expect(commentView(popup.hoverEl)!.state.selection.main.head).toBe(5);

  commentView(popup.hoverEl)!.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  commentField(popup.hoverEl)!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  const editor = commentView(popup.hoverEl)!;
  expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
});

it("opens the comment editor in the comment's place from a click on the comment", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;

  commentField(popup.hoverEl)!.click();

  expect(current(h.surface).floating).toMatchObject({ commenting: true });
  expect(commentView(popup.hoverEl)).not.toBeNull();
  expect(commentText(popup.hoverEl)).toBeNull();
});

it("keeps a click that selected the comment's text a read", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const field = commentField(popup.hoverEl)!;
  const range = document.createRange();
  range.selectNodeContents(field);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);

  field.click();
  document.getSelection()!.removeAllRanges();

  expect(current(h.surface).floating).toMatchObject({ commenting: false });
  expect(commentView(popup.hoverEl)).toBeNull();
});

it("draws the comment read-only while a write is pending on it", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  expect(commentField(popup.hoverEl)?.hasAttribute("aria-disabled")).toBe(
    false,
  );
  const release = h.zotero.holdWrites();

  key(h, "3");

  await vi.waitFor(() =>
    expect(commentField(popup.hoverEl)?.getAttribute("aria-disabled")).toBe(
      "true",
    ),
  );
  expect(commentText(popup.hoverEl)?.textContent).toBe("<p>worth quoting</p>");
  release();
  await settled(h, "WRDS2222");
});

it("keeps a blocked comment field in the tab order, and spends its press on the reason", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED], {
    kind: "authorization-required",
  });
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const field = commentField(popup.hoverEl)!;
  expect(field.tabIndex).toBe(0);
  expect(field.hasAttribute("data-blocked")).toBe(true);

  field.click();

  expect(current(h.surface).floating).toMatchObject({ commenting: false });
  expect(commentView(popup.hoverEl)).toBeNull();
  expect(h.gestures.blockedPress).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ action: "allow-editing" }),
  );
});

it("adds a comment from the empty comment field, and saves and closes it on Escape", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  h.selection.select("PARA7777");
  const popup = h.popup()!;
  expect(popup.hoverEl.querySelector("[data-zt-verb='comment']")).toBeNull();

  commentField(popup.hoverEl)!.click();

  const editor = commentView(popup.hoverEl)!;
  expect(commentField(popup.hoverEl)).toBeNull();
  expect(popup.hoverEl.querySelector("button.mod-cta")).toBeNull();
  editor.dispatch({ changes: { from: 0, insert: "new note" } });

  editor.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

  expect(commentView(popup.hoverEl)).toBeNull();
  expect(current(h.surface).floating).toMatchObject({ commenting: false });
  await vi.waitFor(() =>
    expect(h.zotero.at("PARA7777")?.comment).toBe("new note"),
  );
});

it("keeps the comment's Write Conflict through a later conflict on the Quoted Text", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  h.zotero.changeInZotero("WRDS2222", { comment: "<p>theirs</p>" });
  h.zotero.answerNextWrite(() => staleVersionPatch());
  h.repository.editTextField("comment", "WRDS2222", "<p>mine</p>");
  await h.repository.submitTextField("comment", "WRDS2222");
  h.selection.select("WRDS2222");
  const popup = h.popup()!;
  const conflict = () =>
    popup.hoverEl.querySelector(`.${themeHook.annotConflict}`);
  expect(conflict()).not.toBeNull();

  h.zotero.changeInZotero("WRDS2222", { text: "theirs" });
  h.zotero.answerNextWrite(() => staleVersionPatch());
  h.repository.editTextField("text", "WRDS2222", "mine");
  await h.repository.submitTextField("text", "WRDS2222");
  expect(h.repository.mutationFor("WRDS2222")).toMatchObject({
    conflict: { write: "text" },
  });

  expect(conflict()).not.toBeNull();
});

it("closes the open editor on Escape after editing became blocked", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;

  update(
    h.surface,
    ingestCapability({ kind: "authorization-required" }, READER_NOW),
  );
  editor.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

  expect(commentView(popup.hoverEl)).toBeNull();
  expect(current(h.surface).floating).toMatchObject({ commenting: false });
  expect(h.gestures.blockedPress).not.toHaveBeenCalled();
});

it("selects a landed mark without a popup, and opens one for the next selection", async () => {
  await using h = await setup();

  h.selection.select("WRDS2222", { popup: false });
  h.sync();

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.reported).toEqual([["WRDS2222"]]);
  expect(h.popup()).toBeNull();

  h.selection.select("PARA7777");
  expect(h.popup()?.staticPos).toEqual({ x: 300, y: 192 });
});

function tagInput(root: HTMLElement): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(".zt-annot-tag-input");
}

it("saves a tag session once as it ends, from the tag verb or a new selection", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const verb = () =>
    popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!;

  verb().click();
  expect(current(h.surface).floating).toMatchObject({ tagging: true });
  tagInput(popup.hoverEl)!.value = "figure";
  await settled(h, "WRDS2222");
  expect(h.writes()).toEqual([]);

  verb().click();
  expect(current(h.surface).floating).toMatchObject({ tagging: false });
  await vi.waitFor(() =>
    expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure"]),
  );
  expect(h.writes()).toHaveLength(1);

  verb().click();
  tagInput(popup.hoverEl)!.value = "method";
  h.selection.select("PARA7777");
  await vi.waitFor(() =>
    expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure", "method"]),
  );
  expect(h.writes()).toHaveLength(2);
});

it("closes only the tag editor for Escape, and keeps the selection", async () => {
  await using h = await setup([PARAGRAPH, { ...WORD, tags: ["figure"] }]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!.click();
  popup.hoverEl.querySelector<HTMLElement>(".zt-annot-tag-remove")!.click();

  expect(h.selection.escape()).toBe(true);

  expect(current(h.surface).floating).toMatchObject({
    key: "WRDS2222",
    tagging: false,
  });
  await vi.waitFor(() => expect(h.zotero.at("WRDS2222")?.tags).toEqual([]));
  expect(h.writes()).toHaveLength(1);
});

it("takes no typed name into a tag draft a database switch hid", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!.click();
  expect(current(h.surface).tagDrafts.has("WRDS2222")).toBe(true);
  tagInput(popup.hoverEl)!.value = "typed before the switch";

  await h.switchDatabase();

  expect(current(h.surface).floating).not.toMatchObject({ tagging: true });
  expect(tagInput(popup.hoverEl)).toBeNull();
  expect(current(h.surface).tagDrafts.has("WRDS2222")).toBe(false);
  await settled(h, "WRDS2222");
  expect(h.writes()).toEqual([]);
});

it("opens no tag editor while no tag session can start", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  await h.bridge.runPromise(h.localApiService.forgetAuthorization);
  await h.repository.probe();

  expect(h.popup()).not.toBeNull();
  expect(h.repository.capabilityFor("RGRPDF24").kind).not.toBe("writable");
  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!.click();

  expect(current(h.surface).floating).toMatchObject({ tagging: false });
  expect(tagInput(popup.hoverEl)).toBeNull();
});

it("binds the held tags panel to Save tags and Discard, and keeps it through a refresh", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  const button = (label: string) =>
    [...popup.hoverEl.querySelectorAll("button")].find(
      (el) => el.textContent === label,
    );
  async function holdTag(name: string): Promise<void> {
    const verb = () =>
      popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!;
    verb().click();
    tagInput(popup.hoverEl)!.value = name;
    h.zotero.answerNextWrite(() =>
      Promise.reject(new AbortError("reader closed")),
    );
    verb().click();
    await vi.waitFor(() =>
      expect(button(m.annot_view_tags_save())).toBeDefined(),
    );
  }

  await holdTag("figure");
  const save = button(m.annot_view_tags_save());
  expect(save).toBeDefined();

  const release = h.zotero.holdWrites();
  h.repository.editTextField("comment", "WRDS2222", "worth quoting");
  const commenting = h.repository.submitTextField("comment", "WRDS2222");
  await reread(h);
  expect(current(h.surface).mutations.get("WRDS2222")).toEqual({
    kind: "pending",
    write: "comment",
  });
  expect(button(m.annot_view_tags_save())).toBe(save);
  release();
  await commenting;

  save!.click();
  await vi.waitFor(() =>
    expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure"]),
  );
  await vi.waitFor(() =>
    expect(button(m.annot_view_tags_save())).toBeUndefined(),
  );

  await holdTag("method");
  update(
    h.surface,
    ingestCapability({ kind: "authorization-required" }, READER_NOW),
  );
  button(m.capability_enable_editing())!.click();
  expect(h.gestures.allowEditing).toHaveBeenCalledOnce();

  button(m.annot_view_comment_discard())!.click();
  await vi.waitFor(() =>
    expect(button(m.annot_view_tags_save())).toBeUndefined(),
  );
  await settled(h, "WRDS2222");
  expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure"]);
});

it("falls back to the comment field, and closes the editor, when no draft can be started", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  await h.bridge.runPromise(h.localApiService.forgetAuthorization);
  await h.repository.probe();

  expect(h.popup()).not.toBeNull();
  expect(h.repository.capabilityFor("RGRPDF24").kind).not.toBe("writable");

  update(h.surface, setCommenting(true));

  const popup = h.popup()!;
  expect(commentView(popup.hoverEl)).toBeNull();
  expect(commentField(popup.hoverEl)).not.toBeNull();
  expect(current(h.surface).floating).toMatchObject({ commenting: false });
});

const FIGURE = annotation("FIGR3333", "image", {
  pageIndex: 0,
  rects: [[100, 300, 300, 500]],
});
const ON_FIGURE = { x: 200, y: 392 };
const BOTTOM_RIGHT = { x: 300, y: 492 };

function pointer(
  node: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup",
  { x, y }: { x: number; y: number },
): void {
  node.dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      pointerId: 1,
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function geometrySaved(h: Harness, annotationKey: string): Promise<void> {
  await h.selection.adjusted;
  await settled(h, annotationKey);
}

async function figureSelected(capability?: EditingCapability) {
  const h = await setup([FIGURE], capability);
  click(h.page.div, ON_FIGURE);
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
  return h;
}

it("moves the selected image by its body", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  await geometrySaved(h, "FIGR3333");

  expect(h.zotero.at("FIGR3333")).toMatchObject({
    position: { pageIndex: 0, rects: [[130, 310, 330, 510]] },
    sortIndex: "00000|000012|00517",
  });
});

it("sends nothing for a Geometry Edit whose view closes while its Sort Index is read", async () => {
  await using h = await figureSelected();
  const { promise, resolve } = Promise.withResolvers<string>();
  h.sortIndex.mockReturnValueOnce(promise);

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  expect(h.sortIndex).toHaveBeenCalledOnce();
  h[Symbol.dispose]();
  resolve("00000|000012|00517");
  await h.selection.adjusted;
  await reread(h);

  expect(h.writes()).toEqual([]);
  expect(h.notices).toEqual([]);
});

it("tells a Geometry Edit Zotero refused after its view closed", async () => {
  await using h = await figureSelected();
  const { promise, resolve } = Promise.withResolvers<void>();
  const called = Promise.withResolvers<void>();
  const patch = vi
    .spyOn(h.service, "patchGeometry")
    .mockImplementationOnce(() => {
      called.resolve();
      return Effect.promise(() => promise).pipe(
        Effect.as<MutationState>({
          kind: "failed",
          failure: { kind: "not-found" },
        }),
      );
    });

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  await called.promise;
  expect(patch).toHaveBeenCalledOnce();
  h[Symbol.dispose]();
  resolve();
  await h.selection.adjusted;

  expect(h.notices.map(({ messages }) => messages)).toEqual([
    [m.pdf_adjust_failed({ reason: m.annot_view_write_reason_deleted() })],
  ]);
});

it("moves the selected ink by its body, from anywhere in its padded stroke box", async () => {
  const stroke = annotation("INK44444", "ink", {
    pageIndex: 0,
    width: 2,
    paths: [[100, 300, 200, 400]],
  });
  await using h = await setup([stroke]);
  click(h.page.div, { x: 150, y: 442 });
  expect([...h.selection.selected]).toEqual(["INK44444"]);

  pointer(h.page.div, "pointerdown", { x: 150, y: 496 });
  pointer(h.containerEl, "pointermove", { x: 180, y: 476 });
  pointer(h.containerEl, "pointerup", { x: 180, y: 476 });
  await geometrySaved(h, "INK44444");

  expect(h.zotero.at("INK44444")).toMatchObject({
    position: { pageIndex: 0, width: 2, paths: [[130, 320, 230, 420]] },
    sortIndex: "00000|000012|00517",
  });
});

it("writes nothing for a release that did not move, and keeps the selection", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  expect(h.popup()).toBeNull();
  pointer(h.containerEl, "pointerup", BOTTOM_RIGHT);
  h.page.div.dispatchEvent(
    new MouseEvent("click", { clientX: 300, clientY: 492, bubbles: true }),
  );
  await geometrySaved(h, "FIGR3333");

  expect(h.writes()).toEqual([]);
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
  expect(h.popup()).not.toBeNull();
});

it("cancels a drag on Escape, writes nothing, and keeps the mark selected", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  key(h, "Escape");
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h, "FIGR3333");

  expect(h.writes()).toEqual([]);
  expect(current(h.surface).floating).toMatchObject({ key: "FIGR3333" });
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
});

it("hides the Mark Popup during a drag and hangs it again on release", async () => {
  await using h = await figureSelected();
  expect(h.popup()).not.toBeNull();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  expect(h.popup()).toBeNull();
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  expect(h.popup()).toBeNull();

  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  expect(h.popup()).not.toBeNull();
  await h.selection.adjusted;
});

it("takes a press on a handle as an ordinary click while editing is not live", async () => {
  await using h = await figureSelected({
    kind: "read-only",
    reason: "library-read-only",
  });

  pointer(h.page.div, "pointerdown", { x: 299, y: 491 });
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h, "FIGR3333");

  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.writes()).toEqual([]);
});

it("snaps a refused write back to the confirmed geometry", async () => {
  await using h = await figureSelected();
  h.zotero.answerNextWrite(() => libraryReadOnly());

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  expect(current(h.surface).floating).toMatchObject({
    adjust: { phase: "saving" },
  });
  await geometrySaved(h, "FIGR3333");

  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.zotero.at("FIGR3333")?.position).toMatchObject({
    rects: [[100, 300, 300, 500]],
  });
  await vi.waitFor(() =>
    expect(
      current(h.surface).records.find(({ key }) => key === "FIGR3333")
        ?.position,
    ).toMatchObject({ rects: [[100, 300, 300, 500]] }),
  );
});

it("takes a press on a handle where it is drawn on a page turned a quarter turn", async () => {
  await using h = await setup([FIGURE]);
  h.page.viewport = viewport({ rotation: 90, scale: 1.5 });
  h.page.div.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 792,
    height: 612,
  });
  click(h.page.div, { x: 400, y: 200 });
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);

  pointer(h.page.div, "pointerdown", { x: 300, y: 300 });
  pointer(h.containerEl, "pointermove", { x: 310, y: 320 });
  pointer(h.containerEl, "pointerup", { x: 310, y: 320 });
  await geometrySaved(h, "FIGR3333");

  expect(h.zotero.at("FIGR3333")).toMatchObject({
    position: { pageIndex: 0, rects: [[100, 310, 320, 500]] },
    sortIndex: "00000|000012|00517",
  });
});

it("leaves a drag beside the selected image to the text selection", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", { x: 400, y: 392 });
  pointer(h.containerEl, "pointermove", { x: 450, y: 392 });
  pointer(h.containerEl, "pointerup", { x: 450, y: 392 });
  await geometrySaved(h, "FIGR3333");

  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.writes()).toEqual([]);
});

const QUOTE = annotation("QUTE5555", "highlight", {
  pageIndex: 0,
  rects: [[100, 300, 200, 312]],
});
const ON_QUOTE = { x: 150, y: 486 };
const QUOTE_END = { x: 201, y: 486 };

async function quoteSelected() {
  const h = await setup([QUOTE]);
  click(h.page.div, ON_QUOTE);
  expect([...h.selection.selected]).toEqual(["QUTE5555"]);
  return h;
}

it("drops a range the document answers after Escape took its drag back", async () => {
  await using h = await quoteSelected();
  let answer!: (selected: SelectedText) => void;
  h.adjustRange.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );

  pointer(h.page.div, "pointerdown", QUOTE_END);
  pointer(h.containerEl, "pointermove", { x: 260, y: 486 });
  key(h, "Escape");
  pointer(h.page.div, "pointerdown", QUOTE_END);
  answer({
    pageIndex: 0,
    rects: [[100, 300, 260, 312]],
    text: "the quote, one word longer",
  });
  await h.selection.ranged;

  expect(current(h.surface).floating).toMatchObject({
    adjust: { phase: "pressed", proposal: QUOTE.position },
  });
});

it("settles the dragged range once the document answers it", async () => {
  await using h = await quoteSelected();
  let answer!: (selected: SelectedText) => void;
  h.adjustRange.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );

  pointer(h.page.div, "pointerdown", QUOTE_END);
  pointer(h.containerEl, "pointermove", { x: 260, y: 486 });
  const ranged = h.selection.ranged;
  answer({
    pageIndex: 0,
    rects: [[100, 300, 260, 312]],
    text: "the quote, one word longer",
  });
  await ranged;

  expect(current(h.surface).floating).toMatchObject({
    adjust: { proposal: { pageIndex: 0, rects: [[100, 300, 260, 312]] } },
  });
});

it("hides the Mark Popup at the press on a range's end, before the document answers", async () => {
  await using h = await quoteSelected();
  expect(h.popup()).not.toBeNull();

  pointer(h.page.div, "pointerdown", QUOTE_END);
  expect(h.popup()).toBeNull();

  pointer(h.containerEl, "pointerup", QUOTE_END);
  await h.selection.adjusted;
  expect(h.popup()).not.toBeNull();
});

it("leaves a press inside the selected highlight to the text selection", async () => {
  await using h = await quoteSelected();

  pointer(h.page.div, "pointerdown", ON_QUOTE);
  pointer(h.containerEl, "pointermove", { x: 180, y: 486 });
  pointer(h.containerEl, "pointerup", { x: 180, y: 486 });
  await h.selection.adjusted;

  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.adjustRange).not.toHaveBeenCalled();
});

it("commits one Geometry Edit for Shift+ArrowRight on the selected image, with a recomputed Sort Index", async () => {
  await using h = await figureSelected();

  chord(h, "ArrowRight", { shiftKey: true });
  await geometrySaved(h, "FIGR3333");

  expect(h.sortIndex).toHaveBeenCalledWith({
    kind: "pdf-rects",
    pageIndex: 0,
    rects: [[100, 300, 305, 500]],
  });
  expect(h.writes()).toHaveLength(1);
  expect(h.zotero.at("FIGR3333")).toMatchObject({
    position: { pageIndex: 0, rects: [[100, 300, 305, 500]] },
    sortIndex: "00000|000012|00517",
  });
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
});

it("nudges the selected image five points down the page for Alt+ArrowDown", async () => {
  await using h = await figureSelected();

  chord(h, "ArrowDown", { altKey: true });
  await geometrySaved(h, "FIGR3333");

  expect(h.zotero.at("FIGR3333")).toMatchObject({
    position: { pageIndex: 0, rects: [[100, 295, 300, 495]] },
    sortIndex: "00000|000012|00517",
  });
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
});

it("keeps walking the reading order with a plain arrow while an image is selected", async () => {
  await using h = await setup([FIGURE, WORD]);
  click(h.page.div, ON_FIGURE);

  key(h, "ArrowUp");
  key(h, "ArrowRight");
  await geometrySaved(h, "FIGR3333");

  expect(h.writes()).toEqual([]);
  expect([...h.selection.selected]).not.toEqual(["FIGR3333"]);
});

it("writes nothing for a Geometry Edit key while editing is not live, and says why", async () => {
  await using h = await figureSelected({
    kind: "read-only",
    reason: "library-read-only",
  });

  chord(h, "ArrowRight", { shiftKey: true });
  chord(h, "ArrowDown", { shiftKey: true });
  chord(h, "ArrowDown", { altKey: true });
  await geometrySaved(h, "FIGR3333");

  expect(h.writes()).toEqual([]);
  expect(h.gestures.reportBlockedGesture).toHaveBeenCalledTimes(3);
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
});

it("steps a highlight's start for Mod+Shift+ArrowLeft, saving its quoted text", async () => {
  vi.spyOn(Keymap, "isModifier").mockImplementation(
    (event, modifier) => modifier === "Mod" && event.metaKey,
  );
  await using h = await quoteSelected();
  h.adjustRange.mockResolvedValue({
    pageIndex: 0,
    rects: [[95, 300, 200, 312]],
    text: "a quote",
  });

  chord(h, "ArrowLeft", { shiftKey: true, metaKey: true });
  await geometrySaved(h, "QUTE5555");

  expect(h.adjustRange).toHaveBeenCalledWith({
    position: QUOTE.position,
    end: "start",
    step: "left",
  });
  expect(h.zotero.at("QUTE5555")).toMatchObject({
    position: { pageIndex: 0, rects: [[95, 300, 200, 312]] },
    sortIndex: "00000|000012|00517",
    text: "a quote",
  });
});

it("steps a highlight's end for Shift+ArrowDown, and writes nothing for a step the document refuses", async () => {
  await using h = await quoteSelected();

  chord(h, "ArrowDown", { shiftKey: true });
  await geometrySaved(h, "QUTE5555");

  expect(h.adjustRange).toHaveBeenCalledWith({
    position: QUOTE.position,
    end: "end",
    step: "down",
  });
  expect(h.writes()).toEqual([]);
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect([...h.selection.selected]).toEqual(["QUTE5555"]);
});

const LOCKED_WORD = {
  ...WORD,
  key: "PUPR5FG5",
  comment: "<p>imported with the file</p>",
};
const LOCKED_FIGURE = { ...FIGURE, key: "PUPR5FG5" };
const LOCK_REASON = m.annot_view_lock_external();

async function lockedSelected(
  record: AnnotationRecord,
  at: { x: number; y: number },
  capability?: EditingCapability,
) {
  const h = await setup([record], capability, { external: ["PUPR5FG5"] });
  expect(current(h.surface).records[0]?.lock).toEqual({ reason: "external" });
  click(h.page.div, at);
  expect([...h.selection.selected]).toEqual(["PUPR5FG5"]);
  return h;
}

it("dims the Mark Popup's colour, tag and delete verbs on a Locked Annotation, with the Lock Reason", async () => {
  await using h = await lockedSelected(LOCKED_WORD, ON_WORD);
  const popup = h.popup()!;

  const verbs = [
    ...popup.hoverEl.querySelectorAll<HTMLElement>("[data-zt-verb]"),
  ];
  expect(
    verbs.map((node) => ({
      verb: node.dataset.ztVerb,
      blocked: node.getAttribute("aria-disabled") === "true",
      tooltip: node.getAttribute("aria-label"),
    })),
  ).toEqual([
    { verb: "color", blocked: true, tooltip: LOCK_REASON },
    { verb: "tags", blocked: true, tooltip: LOCK_REASON },
    { verb: "copy", blocked: false, tooltip: anyOf(String) },
    { verb: "delete", blocked: true, tooltip: LOCK_REASON },
    { verb: "reveal", blocked: false, tooltip: anyOf(String) },
  ]);

  verbs.find((node) => node.dataset.ztVerb === "delete")!.click();
  await settled(h, "PUPR5FG5");
  expect(h.writes()).toEqual([]);
});

it("spends a press on a Locked Annotation's comment on the Lock Reason, with no action", async () => {
  await using h = await lockedSelected(LOCKED_WORD, ON_WORD);
  const popup = h.popup()!;
  const field = commentField(popup.hoverEl)!;
  expect(field.hasAttribute("data-blocked")).toBe(true);

  field.click();
  field.click();

  expect(commentView(popup.hoverEl)).toBeNull();
  expect(current(h.surface).floating).toMatchObject({ commenting: false });
  expect(h.gestures.blockedPress.mock.calls).toEqual([
    [{ reason: LOCK_REASON, action: null, source: "lock" }],
    [{ reason: LOCK_REASON, action: null, source: "lock" }],
  ]);
});

it("gives a Locked Annotation no Mark Handles, and moves it by no drag", async () => {
  await using h = await lockedSelected(LOCKED_FIGURE, ON_FIGURE);
  expect(selectMarkHandles(current(h.surface))).toBe(false);

  for (const [from, to] of [
    [BOTTOM_RIGHT, { x: 340, y: 517 }],
    [ON_FIGURE, { x: 240, y: 420 }],
  ] as const) {
    pointer(h.page.div, "pointerdown", from);
    pointer(h.containerEl, "pointermove", to);
    expect(current(h.surface).floating).not.toHaveProperty("adjust");
    pointer(h.containerEl, "pointerup", to);
  }
  await geometrySaved(h, "PUPR5FG5");

  expect(h.writes()).toEqual([]);
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
});

it("refuses every edit key on a Locked Annotation with the Lock Reason, on every press", async () => {
  await using h = await lockedSelected(LOCKED_FIGURE, ON_FIGURE);

  key(h, "3");
  key(h, "Delete");
  key(h, "Backspace");
  chord(h, "ArrowRight", { shiftKey: true });
  chord(h, "ArrowDown", { altKey: true });
  await geometrySaved(h, "PUPR5FG5");

  expect(h.writes()).toEqual([]);
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.gestures.blockedPress.mock.calls).toEqual(
    Array.from({ length: 5 }, () => [
      { reason: LOCK_REASON, action: null, source: "lock" },
    ]),
  );
  expect(h.gestures.reportBlockedGesture).not.toHaveBeenCalled();
});

it("refuses a Geometry Edit the lock takes on during the drag, on release", async () => {
  await using h = await setup([LOCKED_FIGURE]);
  click(h.page.div, ON_FIGURE);
  const answered: MutationState[] = [];
  const patch = h.service.patchGeometry.bind(h.service);
  vi.spyOn(h.service, "patchGeometry").mockImplementation((...args) =>
    patch(...args).pipe(
      Effect.tap((state) => Effect.sync(() => answered.push(state))),
    ),
  );

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  h.importFromPdf("PUPR5FG5");
  await vi.waitFor(() =>
    expect(current(h.surface).records[0]?.lock).toEqual({ reason: "external" }),
  );
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h, "PUPR5FG5");

  expect(h.writes()).toEqual([]);
  expect(answered).toEqual([
    { kind: "failed", failure: { kind: "locked", reason: "external" } },
  ]);
});

it("names a Geometry Edit in its failure, and gives a lock its Lock Reason alone", () => {
  expect(
    geometryFailureMessage({ kind: "locked", reason: "external" }, READER_NOW),
  ).toBe(LOCK_REASON);
  expect(geometryFailureMessage({ kind: "not-found" }, READER_NOW)).toBe(
    m.pdf_adjust_failed({ reason: m.annot_view_write_reason_deleted() }),
  );
});

it("refuses a group Delete or colour key with one Locked Annotation before the confirmation, with its Lock Reason", async () => {
  await using h = await setup([PARAGRAPH, LOCKED_WORD], undefined, {
    external: ["PUPR5FG5"],
  });
  using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
  h.selection.selectMarks(["PARA7777", "PUPR5FG5"]);

  key(h, "Delete");
  key(h, "3");
  await settled(h, "PUPR5FG5");

  expect(ask).not.toHaveBeenCalled();
  expect(h.writes()).toEqual([]);
  expect(h.gestures.blockedPress.mock.calls).toEqual([
    [{ reason: LOCK_REASON, action: null, source: "lock" }],
    [{ reason: LOCK_REASON, action: null, source: "lock" }],
  ]);
});

it("answers an edit key on a Locked Annotation with the Editing Capability's block first", async () => {
  await using h = await lockedSelected(LOCKED_FIGURE, ON_FIGURE, {
    kind: "read-only",
    reason: "library-read-only",
  });

  key(h, "Delete");
  chord(h, "ArrowRight", { shiftKey: true });
  chord(h, "ArrowDown", { altKey: true });
  await geometrySaved(h, "PUPR5FG5");

  expect(h.writes()).toEqual([]);
  expect(h.gestures.reportBlockedGesture).toHaveBeenCalledTimes(3);
  expect(h.gestures.blockedPress).not.toHaveBeenCalled();
});

it("keeps the tag editor closed for a press on a Locked Annotation's tag verb", async () => {
  await using h = await lockedSelected(LOCKED_WORD, ON_WORD);
  const popup = h.popup()!;

  popup.hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!.click();

  expect(current(h.surface).floating).toMatchObject({ tagging: false });
  expect(h.repository.tagDraftFor("PUPR5FG5")).toBeNull();
  expect(h.writes()).toEqual([]);
});

it("stops a geometry edit waiting for its PDF sort index when the runtime closes", async () => {
  await using h = await figureSelected();
  const read = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  h.sortIndex.mockImplementationOnce(() => {
    started.resolve();
    return read.promise;
  });
  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  await started.promise;
  try {
    await h.closeRuntime();
    await h.selection.adjusted;
    expect(h.writes()).toEqual([]);
    expect(h.gestures.reportBlockedGesture).not.toHaveBeenCalled();
  } finally {
    read.resolve("00000|000012|00517");
    await h.selection.adjusted;
  }
  expect(h.writes()).toEqual([]);
});

it("ends a geometry edit whose PDF read fails without sending a patch", async () => {
  await using h = await figureSelected();
  h.sortIndex.mockRejectedValueOnce(new Error("Worker was destroyed"));
  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });

  await expect(h.selection.adjusted).resolves.toBeUndefined();
  expect(h.writes()).toEqual([]);
  expect(selectAdjust(current(h.surface))).toBeNull();
});

const LOST_REPLY = m.annot_view_write_failed({
  reason: m.annot_view_write_reason_unknown_outcome(),
});

function loseNextReply(h: Harness): void {
  h.zotero.answerNextWrite(() =>
    Promise.reject(new AbortError("The reply was lost")),
  );
}

it("says why a colour key's recolour did not land", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  loseNextReply(h);

  key(h, "3");

  await vi.waitFor(() =>
    expect(h.notices.map(({ messages }) => messages)).toEqual([[LOST_REPLY]]),
  );
});

it("logs a grouped recolour report defect without an unhandled rejection", async () => {
  const notifier = testNotifier();
  const defect = new Error("The write notice could not open");
  const showing = Promise.withResolvers<void>();
  using _show = vi.spyOn(notifier.service, "show").mockImplementationOnce(() =>
    Effect.andThen(
      Effect.sync(() => showing.resolve()),
      cannotFail("The test makes the write notice fail to open", defect),
    ),
  );
  await using h = await setup(undefined, undefined, { notifier });
  h.selection.selectMarks(["PARA7777", "WRDS2222"]);
  loseNextReply(h);

  using logs = captureLogRecords("warning");
  using listeners = new DisposableStack();
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  listeners.defer(() => process.off("unhandledRejection", unhandled));

  key(h, "3");
  await showing.promise;
  await yieldToMain();

  expect.soft(unhandled).not.toHaveBeenCalled();
  expect(logs.records).toContainEqual(
    expect.objectContaining({
      level: "warning",
      category: ["zotlit", "obsidian", "pdf-annotation-editor"],
      properties: objectContaining({
        error: objectContaining({ cause: defect }),
      }),
    }),
  );
});

it("keeps a grouped recolour report silent when the runtime closes", async () => {
  const notifier = testNotifier();
  const showing = Promise.withResolvers<void>();
  const interrupted = vi.fn<() => void>();
  using _show = vi.spyOn(notifier.service, "show").mockImplementationOnce(() =>
    Effect.sync(() => showing.resolve()).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Effect.sync(interrupted)),
    ),
  );
  await using h = await setup(undefined, undefined, { notifier });
  h.selection.selectMarks(["PARA7777", "WRDS2222"]);
  loseNextReply(h);

  using listeners = new DisposableStack();
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  listeners.defer(() => process.off("unhandledRejection", unhandled));

  key(h, "3");
  await showing.promise;
  using logs = captureLogRecords();
  await h.closeRuntime();
  await yieldToMain();

  expect(interrupted).toHaveBeenCalledOnce();
  expect(unhandled).not.toHaveBeenCalled();
  expect(logs.records).toEqual([]);
});

it("says why once for a group Delete that did not land", async () => {
  await using h = await setup();
  using _ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
  h.selection.selectMarks(["PARA7777", "WRDS2222"]);
  loseNextReply(h);

  key(h, "Delete");

  await vi.waitFor(() =>
    expect(h.notices.map(({ messages }) => messages)).toEqual([[LOST_REPLY]]),
  );
});

it("raises no notice for a Delete that landed", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  key(h, "Delete");

  await vi.waitFor(() => expect(h.zotero.at("WRDS2222")).toBeNull());
  await settled(h, "WRDS2222");
  expect(h.notices).toEqual([]);
});

it("says why a Geometry Edit did not land, naming the edit", async () => {
  await using h = await figureSelected();
  loseNextReply(h);

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h, "FIGR3333");

  expect(h.notices.map(({ messages }) => messages)).toEqual([
    [
      m.pdf_adjust_failed({
        reason: m.annot_view_write_reason_unknown_outcome(),
      }),
    ],
  ]);
});

function dragFrom(node: HTMLElement) {
  const dataTransfer = new DataTransfer();
  const setDragImage = vi.fn<DataTransfer["setDragImage"]>();
  dataTransfer.setDragImage = setDragImage;
  const event = new DragEvent("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  node.dispatchEvent(event);
  return { dataTransfer, setDragImage };
}

it("drags the selected highlight out of the reader as its Annotation", async () => {
  const quoted = { ...WORD, text: "simple rules" };
  await using h = await setup([PARAGRAPH, quoted]);
  click(h.page.div, ON_WORD);

  pointer(h.page.div, "pointerdown", ON_WORD);
  expect(h.page.div.draggable).toBe(true);
  const { dataTransfer, setDragImage } = dragFrom(h.page.div);

  expect(h.draggedOut).toHaveBeenCalledOnce();
  const [event, record] = h.draggedOut.mock.calls[0]!;
  expect(event.dataTransfer).toBe(dataTransfer);
  expect(event.currentTarget).toBe(h.containerEl);
  expect(record.key).toBe("WRDS2222");
  const [ghost] = setDragImage.mock.calls[0]!;
  expect(ghost).not.toBe(h.page.div);
  expect(ghost.textContent).toBe("simple rules");

  h.page.div.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
  expect(h.page.div.draggable).toBeFalsy();
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});

it("leaves a drag from an unselected mark to the browser's own text drag", async () => {
  await using h = await setup();

  pointer(h.page.div, "pointerdown", ON_WORD);
  dragFrom(h.page.div);

  expect(h.page.div.draggable).toBeFalsy();
  expect(h.draggedOut).not.toHaveBeenCalled();
});

it("leaves a press beside the selected mark to the browser's text selection", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  pointer(h.page.div, "pointerdown", ON_PAGE);
  dragFrom(h.page.div);

  expect(h.page.div.draggable).toBeFalsy();
  expect(h.draggedOut).not.toHaveBeenCalled();
});

it("leaves a drag of text selected over the selected mark to the text", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  vi.mocked(window.getSelection).mockReturnValue(
    selectionAnchoredAt(h.page.div),
  );

  pointer(h.page.div, "pointerdown", ON_WORD);
  dragFrom(h.page.div);

  expect(h.page.div.draggable).toBeFalsy();
  expect(h.draggedOut).not.toHaveBeenCalled();
});

it("lets go of the drag a press armed once the press is released", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  pointer(h.page.div, "pointerdown", ON_WORD);
  pointer(h.containerEl, "pointerup", ON_WORD);

  expect(h.page.div.draggable).toBeFalsy();
});

it("keeps a press on the body of a mark that moves by it a Geometry Edit", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  dragFrom(h.page.div);

  expect(h.page.div.draggable).toBeFalsy();
  expect(h.draggedOut).not.toHaveBeenCalled();
  pointer(h.containerEl, "pointerup", ON_FIGURE);
});

it("drags a mark that moves by its body out while editing is not live", async () => {
  await using h = await figureSelected({
    kind: "read-only",
    reason: "library-read-only",
  });

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  dragFrom(h.page.div);

  expect(h.draggedOut.mock.calls.map(([, record]) => record.key)).toEqual([
    "FIGR3333",
  ]);
});
