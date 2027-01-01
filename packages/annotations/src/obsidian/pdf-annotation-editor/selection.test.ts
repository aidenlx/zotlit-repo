// @vitest-environment happy-dom

import type { readerSurfaces } from "#__fixtures__/pdf-annotation-editor.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import { EditorView } from "@codemirror/view";
import { Effect } from "effect";
import { Keymap } from "obsidian";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pressTop } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import * as confirmation from "@zotlit/obsidian-kit/confirm.ts";
import type { RangeAdjustment, SelectedText } from "@zotlit/pdf-structure";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { current, update } from "./reader-surface-model.ts";
import {
  ingestCapability,
  selectAdjust,
  selectCanShowQuestion,
  selectMarkHandles,
  setCommenting,
} from "./reader-surface-state.ts";

import { useFakeTimers } from "#__fixtures__/annotation-repository.ts";
import {
  annotation,
  finger,
  pageView,
  readerOverZotero,
} from "#__fixtures__/pdf-annotation-editor.ts";
import { lockReasonText } from "#core/annotation-repository/lock-copy.ts";

const PARAGRAPH = annotation("PARA7777", "highlight", {
  pageIndex: 0,
  rects: [[100, 600, 500, 640]],
});
const WORD = annotation("WRDS2222", "highlight", {
  pageIndex: 0,
  rects: [[200, 610, 240, 630]],
});
const ON_WORD = { x: 220, y: 172 };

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
  resetMockPlatform();
});

it("takes the smallest mark under a click, puts the tool down for it, and announces the selection", async () => {
  await using h = await setup();
  h.take("highlight");

  click(h.page.div, { x: 5, y: 5 });
  expect(current(h.surface).armed).toBe("highlight");
  click(h.page.div, ON_WORD);

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(current(h.surface).armed).toBeNull();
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

it("steps through the stack under one point, and wraps", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["PARA7777"]);
  click(h.page.div, ON_WORD);
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});

it("leaves a drag across a mark to the browser's own text selection", async () => {
  await using h = await setup();

  click(h.page.div, ON_WORD, { from: { x: 200, y: 172 } });

  expect(h.selection.selected.size).toBe(0);
  expect(h.reported).toEqual([]);
});

it("takes a tap near the screen edge, whose click Android moves", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);

  finger(h.page.div, h.containerEl)({ x: 606, y: 300 });
  h.page.div.dispatchEvent(
    new MouseEvent("click", { clientX: 599, clientY: 300, bubbles: true }),
  );

  expect(h.selection.selected.size).toBe(0);
});

it("takes a tap on the scrollbar, which has no click, and no scroll there", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const touch = finger(h.containerEl, h.containerEl, { pageFits: true });

  touch({ x: 606, y: 300 }, { x: 606, y: 330 });
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);

  touch({ x: 606, y: 300 }, { x: 606, y: 304 });
  expect(h.selection.selected.size).toBe(0);
});

it("opens no popup for a mark in the strip of the view below the scroller of pages", async () => {
  const scroller = createDiv();
  scroller.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 150,
  });
  await using h = await setup(undefined, undefined, {
    pagesEl: () => scroller,
  });
  h.containerEl.append(scroller);
  scroller.append(h.page.div);

  click(h.page.div, ON_WORD);

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.popup()).toBeNull();
});

it("opens the popup of a mark whose bottom the scroller's edge cuts by a few pixels, at that edge", async () => {
  const scroller = createDiv();
  scroller.getBoundingClientRect = rect({
    left: 0,
    top: 0,
    width: 612,
    height: 180,
  });
  await using h = await setup(undefined, undefined, {
    pagesEl: () => scroller,
  });
  h.containerEl.append(scroller);
  scroller.append(h.page.div);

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

it("leaves every key to a text field it was typed into", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const field = h.containerEl.appendChild(document.createElement("input"));

  key(h, "Escape", field);
  key(h, "3", field);
  await h.arrived();

  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
  expect(h.writes()).toEqual([]);
});

it("closes a comment editor when a database switch hides its draft", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  expect(commentView(popup.hoverEl)).not.toBeNull();

  await h.switchDatabase();

  expect(commentView(popup.hoverEl)).toBeNull();
  await h.arrived();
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

  await h.arrived();
  expect(h.zotero.at("WRDS2222")?.comment).toBe("worth quoting");

  expect(commentView(popup.hoverEl)).toBe(editor);
});

async function typeSaved(h: Harness, words: string): Promise<EditorView> {
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;
  type(editor, words);
  await h.arrived();
  return editor;
}

function type(editor: EditorView, words: string): void {
  editor.dispatch({
    changes: { from: editor.state.doc.length, insert: words },
    userEvent: "input.type",
  });
}

it("shows Zotero's change in a comment field whose words are saved, and leaves it in Zotero at the close", async () => {
  await using h = await setup();
  const editor = await typeSaved(h, "mine");

  h.zotero.changeInZotero("WRDS2222", { comment: "mine, and theirs" });
  await h.repository.refresh("RGRPDF24");
  await h.arrived();
  expect(editor.state.doc.toString()).toBe("mine, and theirs");

  h.selection.select(null);
  await h.arrived();
  expect(h.zotero.at("WRDS2222")?.comment).toBe("mine, and theirs");
});

it("keeps the space that the user typed last when Zotero saves the comment without it", async () => {
  await using h = await setup();
  const editor = await typeSaved(h, "worth ");
  expect(h.zotero.at("WRDS2222")?.comment).toBe("worth");

  type(editor, "quoting");
  await h.arrived();

  expect(h.zotero.at("WRDS2222")?.comment).toBe("worth quoting");
});

it("says why an edit key cannot run, rather than writing under a block", async () => {
  await using h = await setup([PARAGRAPH, WORD], {
    kind: "read-only",
    reason: "library-read-only",
  });
  click(h.page.div, ON_WORD);

  key(h, "3");
  key(h, "Delete");
  await h.arrived();

  expect(h.writes()).toEqual([]);
  expect(h.gestures.reportBlockedGesture).toHaveBeenCalledTimes(1);
});

it("keeps the open comment editor of an Annotation deleted in Zotero, and asks about the words typed after that", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;

  h.zotero.eraseInZotero("WRDS2222");
  await h.repository.refresh("RGRPDF24");

  expect(commentView(popup.hoverEl)).toBe(editor);
  editor.dispatch({ changes: { from: 0, insert: "worth quoting" } });
  editor.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await h.arrived();
  await vi.waitFor(() =>
    expect(current(h.surface)).toMatchObject({
      floating: { key: "WRDS2222", commenting: false },
      unsent: new Map([["WRDS2222", { kind: "deleted-in-zotero" }]]),
      records: [{ key: "PARA7777" }, { comment: "worth quoting" }],
    }),
  );
});

it("keeps the open comment editor each time a mark that the user keeps gets a new key", async () => {
  await using h = await setup([PARAGRAPH, WORD]);
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;

  let key = "WRDS2222";
  for (const words of ["worth", " quoting"]) {
    h.zotero.eraseInZotero(key);
    await h.repository.refresh("RGRPDF24");
    type(editor, words);
    await h.adjustRepositoryClock("1 second");
    await vi.waitFor(() =>
      expect(current(h.surface).unsent.get(key)).toMatchObject({
        kind: "deleted-in-zotero",
      }),
    );
    await h.repository.retryWrite(key);

    await h.adjustRepositoryClock("1 second");
    await vi.waitFor(() => expect(h.zotero.added()).toHaveLength(1));
    key = h.zotero.added()[0]!.key;
    await vi.waitFor(() =>
      expect(current(h.surface).floating).toMatchObject({ key }),
    );
    expect(commentView(popup.hoverEl)).toBe(editor);
    await h.repository.refresh("RGRPDF24");
  }

  type(editor, " twice");
  await h.adjustRepositoryClock("1 second");
  await vi.waitFor(() =>
    expect(h.zotero.at(key)?.comment).toBe("worth quoting twice"),
  );
});

it("keeps the open comment field when the library becomes read-only, until the user closes it", async () => {
  await using h = await setup();
  click(h.page.div, ON_WORD);
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;
  type(editor, "worth");

  const { capabilityAt } = current(h.surface);
  const capability = { kind: "read-only", reason: "group-read-only" } as const;
  update(h.surface, ingestCapability(capability, capabilityAt));

  expect(commentView(popup.hoverEl)).toBe(editor);
  expect(editor.state.readOnly).toBe(false);
  update(h.surface, setCommenting(false));
  expect(commentView(popup.hoverEl)).toBeNull();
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

const COMMENTED = { ...WORD, comment: "<p>worth quoting</p>" };

function commentField(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>(".zt-annot-comment-field");
}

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
  await h.arrived();
  expect(h.zotero.at("PARA7777")?.comment).toBe("new note");
});

it.each([
  { how: "a tap", leave: (h: Harness) => h.selection.select(null) },
  { how: "the end of the view", leave: (h) => h.selection[Symbol.dispose]() },
])(
  "tells once what became of the comment that $how closed",
  async ({ leave }) => {
    await using h = await setup([PARAGRAPH, COMMENTED]);
    h.selection.select("PARA7777");
    const { hoverEl } = h.popup()!;
    commentField(hoverEl)!.click();
    commentView(hoverEl)!.dispatch({
      changes: { from: 0, insert: "my words" },
    });

    leave(h);

    const { tellClosedEdit } = h.gestures;
    await vi.waitFor(() => expect(tellClosedEdit).toHaveBeenCalled());
    await h.settled();
    expect(tellClosedEdit).toHaveBeenCalledExactlyOnceWith(
      "PARA7777",
      objectContaining({ kind: "waiting", text: "my words" }),
    );
  },
);

it("keeps the comment's Write Conflict through a later conflict on the Quoted Text", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  h.zotero.changeInZotero("WRDS2222", { comment: "<p>theirs</p>" });
  h.repository.editTextField("comment", "WRDS2222", "<p>mine</p>");
  await h.repository.submitTextField("comment", "WRDS2222");
  await h.arrived();
  h.selection.select("WRDS2222");
  const popup = h.popup()!;
  const conflict = () =>
    popup.hoverEl.querySelector(`.${themeHook.annotConflict}`);
  expect(conflict()).not.toBeNull();

  h.zotero.changeInZotero("WRDS2222", { text: "theirs" });
  h.repository.editTextField("text", "WRDS2222", "mine");
  await h.repository.submitTextField("text", "WRDS2222");
  await h.repository.refresh("RGRPDF24");

  expect(h.repository.mutationFor("WRDS2222")).toMatchObject({
    conflict: { write: "comment" },
  });
  expect(conflict()).not.toBeNull();
});

it("keeps the buttons of a question in place when a read changes the color of its mark", async () => {
  await using h = await setup([PARAGRAPH, COMMENTED]);
  h.zotero.changeInZotero("WRDS2222", { comment: "<p>theirs</p>" });
  h.repository.editTextField("comment", "WRDS2222", "<p>mine</p>");
  await h.repository.submitTextField("comment", "WRDS2222");
  await h.arrived();
  h.selection.select("WRDS2222");
  const popup = h.popup()!;
  const button = popup.hoverEl.querySelector(
    `.${themeHook.annotConflict} button`,
  );
  expect(button).not.toBeNull();

  h.zotero.changeInZotero("WRDS2222", { color: "#ff6666" });
  await h.repository.refresh("RGRPDF24");
  await h.arrived();

  expect(current(h.surface).records[1]).toMatchObject({ color: "#ff6666" });
  expect(popup.hoverEl.contains(button)).toBe(true);
});

it("asks the question again when the user saves from a comment field that Zotero's change waits behind", async () => {
  setMockPlatform({ isMacOS: true });
  await using h = await setup([PARAGRAPH, COMMENTED]);
  h.repository.editTextField("comment", "WRDS2222", "mine");
  h.zotero.changeInZotero("WRDS2222", { comment: "<p>theirs</p>" });
  await h.arrived();
  h.selection.select("WRDS2222");
  const popup = h.popup()!;
  commentField(popup.hoverEl)!.click();
  const editor = commentView(popup.hoverEl)!;

  pressTop(h.app, { key: "Enter", metaKey: true }, editor.contentDOM);

  expect(selectCanShowQuestion(current(h.surface), "WRDS2222")).toBe(true);
  expect(h.repository.textDraftFor("comment", "WRDS2222")).toMatchObject({
    text: "mine",
    state: { kind: "conflict" },
  });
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
  await h.arrived();
  expect(h.writes()).toEqual([]);

  verb().click();
  expect(current(h.surface).floating).toMatchObject({ tagging: false });
  await h.arrived();
  expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure"]);
  expect(h.writes()).toHaveLength(1);

  verb().click();
  tagInput(popup.hoverEl)!.value = "method";
  h.selection.select("PARA7777");
  await h.arrived();
  expect(h.zotero.at("WRDS2222")?.tags).toEqual(["figure", "method"]);
  expect(h.writes()).toHaveLength(2);
});

it("gives the repository each text of the tag field, until it is a tag or the user gives it up", async () => {
  await using h = await setup();
  const typeTag = vi.spyOn(h.service, "typeTag");
  click(h.page.div, ON_WORD);
  const { hoverEl } = h.popup()!;
  hoverEl.querySelector<HTMLElement>("[data-zt-verb='tags']")!.click();
  const told = (text: string) =>
    vi.waitFor(() =>
      expect(typeTag).toHaveBeenLastCalledWith("WRDS2222", text),
    );
  const type = (text: string) => {
    const input = tagInput(hoverEl)!;
    // React reads the text only when the native setter wrote it.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    return input;
  };

  const input = type("meth");
  await told("meth");
  key(h, "Enter", input);
  await told("");

  type("figure");
  await told("figure");
  h.selection.escape();
  await told("");
});

it.each(["comment", "tags", "comment of a closed PDF"] as const)(
  "lets an Annotation deleted in Zotero go after its editor closed: %s",
  async (editor) => {
    await using h = await setup();
    using _view = h.repository.hold(["RGRPDF24"]);
    click(h.page.div, ON_WORD);
    const { hoverEl } = h.popup()!;
    const tagsVerb = hoverEl.querySelector<HTMLElement>(
      "[data-zt-verb='tags']",
    )!;
    if (editor === "tags") {
      tagsVerb.click();
      tagsVerb.click();
    } else {
      commentField(hoverEl)!.click();
      if (editor === "comment")
        key(h, "Escape", hoverEl.querySelector(".cm-content")!);
      else h[Symbol.dispose]();
    }

    h.zotero.eraseInZotero("WRDS2222");
    await h.repository.refresh("RGRPDF24");

    const list = await h.repository.read("RGRPDF24");
    expect(list?.annotations.map(({ key }) => key)).toEqual(["PARA7777"]);
  },
);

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
  await h.arrived();
  expect(h.writes()).toEqual([]);
});

const FIGURE = annotation("FIGR3333", "image", {
  pageIndex: 0,
  rects: [[100, 300, 300, 500]],
});
const ON_FIGURE = { x: 200, y: 392 };
const BOTTOM_RIGHT = { x: 300, y: 492 };
const BESIDE_FIGURE = { x: 330, y: 392 };

function pointer(
  node: HTMLElement,
  type: "pointerdown" | "pointermove" | "pointerup",
  { x, y, pointerId = 1 }: { x: number; y: number; pointerId?: number },
): void {
  node.dispatchEvent(
    new PointerEvent(type, {
      clientX: x,
      clientY: y,
      pointerId,
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function geometrySaved(h: Harness): Promise<void> {
  await h.selection.adjusted;
  await h.arrived();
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
  await geometrySaved(h);

  expect(h.zotero.at("FIGR3333")).toMatchObject({
    position: { pageIndex: 0, rects: [[130, 310, 330, 510]] },
    sortIndex: "00000|000012|00517",
  });
});

async function underFinger(
  record: AnnotationRecord,
  capability?: EditingCapability,
) {
  const pagesEl = createDiv();
  const h = await setup([record], capability, { pagesEl: () => pagesEl });
  h.containerEl.append(pagesEl);
  pagesEl.append(h.page.div);
  return { ...h, pagesEl };
}

it("takes the next touch after a finger moved a mark", async () => {
  await using h = await underFinger(FIGURE);
  const touch = finger(h.page.div, h.pagesEl);
  click(h.page.div, ON_FIGURE);

  touch(ON_FIGURE, { x: 230, y: 392 });
  await geometrySaved(h);
  touch({ x: 230, y: 392 }, { x: 260, y: 392 });
  await geometrySaved(h);

  expect(h.writes()).toHaveLength(2);
});

it("moves a selected image under a finger, not from a control of the reader over it, and scrolls beside it or when it is not selected", async () => {
  await using h = await underFinger(FIGURE);
  const control = h.containerEl.createEl("button");
  click(control, ON_FIGURE);
  expect([...h.selection.selected]).toEqual([]);

  const touch = finger(h.page.div, h.pagesEl);
  const drag = (from: { x: number; y: number }) =>
    touch(from, { x: from.x + 30, y: from.y });

  expect(drag(ON_FIGURE)).toEqual({ scrolled: true, swiped: true });
  click(h.page.div, ON_FIGURE);
  expect(drag(BESIDE_FIGURE)).toEqual({ scrolled: true, swiped: true });
  expect(h.writes()).toEqual([]);

  pointer(control, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  await geometrySaved(h);
  expect(h.writes()).toEqual([]);

  expect(drag(ON_FIGURE)).toEqual({ scrolled: false, swiped: false });
  await geometrySaved(h);
  expect(h.writes()).toHaveLength(1);
});

it("leaves a selected image in place for a tap whose finger moves a little", async () => {
  await using h = await underFinger(FIGURE);
  click(h.page.div, ON_FIGURE);

  finger(h.page.div, h.pagesEl)(ON_FIGURE, { x: 206, y: 392 });
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
});

it("moves a selected image when a repaint removes the shape under the finger", async () => {
  await using h = await underFinger(FIGURE);
  click(h.page.div, ON_FIGURE);
  const shape = h.page.div.createDiv();
  h.containerEl.addEventListener("pointerdown", () => shape.remove());

  const moved = finger(shape, h.pagesEl)(ON_FIGURE, { x: 230, y: 392 });
  await geometrySaved(h);

  expect(moved).toEqual({ scrolled: false, swiped: false });
  expect(h.writes()).toHaveLength(1);
});

it("scrolls under a finger on a selected image that cannot change", async () => {
  await using h = await underFinger(FIGURE, {
    kind: "read-only",
    reason: "zotero-unavailable",
  });
  click(h.page.div, ON_FIGURE);

  expect(finger(h.page.div, h.pagesEl)(ON_FIGURE, { x: 230, y: 392 })).toEqual({
    scrolled: true,
    swiped: true,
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

  expect(h.notices).toHaveLength(1);
});

it("writes nothing for a release that did not move, and keeps the selection", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  expect(h.popup()).toBeNull();
  pointer(h.containerEl, "pointerup", BOTTOM_RIGHT);
  h.page.div.dispatchEvent(
    new MouseEvent("click", { clientX: 300, clientY: 492, bubbles: true }),
  );
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
  expect(h.popup()).not.toBeNull();
});

it("gives a drag back to a pinch when a second finger comes down", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", ON_FIGURE);
  pointer(h.containerEl, "pointermove", { x: 230, y: 382 });
  pointer(h.page.div, "pointerdown", { x: 400, y: 392, pointerId: 2 });
  pointer(h.containerEl, "pointerup", { x: 230, y: 382 });
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
  expect([...h.selection.selected]).toEqual(["FIGR3333"]);
});

it("cancels a drag on Escape, writes nothing, and keeps the mark selected", async () => {
  await using h = await figureSelected();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  key(h, "Escape");
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
  expect(current(h.surface).floating).toMatchObject({ key: "FIGR3333" });
  expect(current(h.surface).floating).not.toHaveProperty("adjust");
});

it("takes a press on a handle as an ordinary click while editing is not live", async () => {
  await using h = await figureSelected({
    kind: "read-only",
    reason: "library-read-only",
  });

  pointer(h.page.div, "pointerdown", { x: 299, y: 491 });
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  await geometrySaved(h);

  expect(current(h.surface).floating).not.toHaveProperty("adjust");
  expect(h.writes()).toEqual([]);
});

it("snaps a move that the device does not store back to the confirmed geometry", async () => {
  await using h = await figureSelected();
  h.disk.refuseNextWrite();

  pointer(h.page.div, "pointerdown", BOTTOM_RIGHT);
  pointer(h.containerEl, "pointermove", { x: 340, y: 517 });
  pointer(h.containerEl, "pointerup", { x: 340, y: 517 });
  expect(current(h.surface).floating).toMatchObject({
    adjust: { phase: "saving" },
  });
  await geometrySaved(h);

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

it("commits one Geometry Edit for Shift+ArrowRight on the selected image, with a recomputed Sort Index", async () => {
  await using h = await figureSelected();

  chord(h, "ArrowRight", { shiftKey: true });
  await geometrySaved(h);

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

it("writes nothing for a Geometry Edit key while editing is not live, and says why", async () => {
  await using h = await figureSelected({
    kind: "read-only",
    reason: "library-read-only",
  });

  chord(h, "ArrowRight", { shiftKey: true });
  chord(h, "ArrowDown", { shiftKey: true });
  chord(h, "ArrowDown", { altKey: true });
  await geometrySaved(h);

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
  await geometrySaved(h);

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
  await geometrySaved(h);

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
const LOCK_REASON = lockReasonText("external");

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
  await geometrySaved(h);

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
  await geometrySaved(h);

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
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
  expect(answered).toEqual([
    { kind: "failed", failure: { kind: "locked", reason: "external" } },
  ]);
});

it("refuses a group Delete or colour key with one Locked Annotation before the confirmation, with its Lock Reason", async () => {
  await using h = await setup([PARAGRAPH, LOCKED_WORD], undefined, {
    external: ["PUPR5FG5"],
  });
  using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
  h.selection.selectMarks(["PARA7777", "PUPR5FG5"]);

  key(h, "Delete");
  key(h, "3");
  await h.arrived();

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
  await geometrySaved(h);

  expect(h.writes()).toEqual([]);
  expect(h.gestures.reportBlockedGesture).toHaveBeenCalledTimes(3);
  expect(h.gestures.blockedPress).not.toHaveBeenCalled();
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
  h.disk.refuseNextWrite();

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
  h.disk.refuseNextWrite();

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

it("says why once for a group Delete that the device does not store", async () => {
  await using h = await setup();
  using _ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
  h.selection.selectMarks(["PARA7777", "WRDS2222"]);
  h.disk.refuseNextWrite();

  key(h, "Delete");

  await vi.waitFor(() => expect(h.notices).toHaveLength(1));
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

  h.page.div.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
  expect(h.page.div.draggable).toBeFalsy();
  expect([...h.selection.selected]).toEqual(["WRDS2222"]);
});
