// @vitest-environment happy-dom

import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import { afterEach, expect, it, vi } from "vitest";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";

import { createTextDraftArea } from "./text-draft.ts";

import {
  annotation,
  pageView,
  readerOverZotero,
} from "#__fixtures__/pdf-annotation-editor.ts";
import { textFieldWording } from "#obsidian/annot-view/card-controls.ts";
import { createFieldEditor } from "#obsidian/annot-view/field-editor.ts";

const MARK: AnnotationRecord = annotation("PARA7777", "highlight", {
  pageIndex: 0,
  rects: [[100, 600, 500, 640]],
});

async function setup(isMacOS: boolean) {
  const stack = new AsyncDisposableStack();
  const containerEl = document.body.appendChild(document.createElement("div"));
  stack.defer(() => containerEl.remove());
  const page = pageView();
  containerEl.append(page.div);
  const reader = await readerOverZotero(stack, {
    containerEl,
    page,
    records: [MARK],
    isMacOS,
  });
  return {
    ...reader,
    containerEl,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("steps once for a held key", async () => {
  await using h = await setup(false);

  h.key({ key: "z", ctrlKey: true });
  h.key({ key: "z", ctrlKey: true, repeat: true });
  h.key({ key: "z", ctrlKey: true, repeat: true });

  expect(h.stepped).toEqual(["undo"]);
});

it("leaves the history keys to a text field they were typed into", async () => {
  await using h = await setup(false);
  const textarea = h.containerEl.appendChild(
    document.createElement("textarea"),
  );

  h.key({ key: "z", ctrlKey: true }, textarea);
  h.key({ key: "y", ctrlKey: true }, textarea);

  expect(h.stepped).toEqual([]);
});

it("leaves the history keys to the comment editor holding focus", async () => {
  await using h = await setup(false);
  const parent = h.containerEl.appendChild(document.createElement("div"));
  using editor = createFieldEditor({
    app: editorApp(),
    parent,
    surface: "popup",
    wording: textFieldWording("comment"),
    text: "Worth citing",
    readOnly: false,
    onChange: vi.fn(),
    onEscape: vi.fn(),
    onSubmit: vi.fn(),
    onBlur: vi.fn(),
  });
  const { view } = editor;
  view.dispatch({
    changes: { from: view.state.doc.length, insert: " twice" },
    userEvent: "input.type",
  });

  h.key({ key: "z", ctrlKey: true }, view.contentDOM);

  expect(view.state.doc.toString()).toBe("Worth citing");
  expect(h.stepped).toEqual([]);

  h.key({ key: "z", ctrlKey: true });
  expect(h.stepped).toEqual(["undo"]);
});

it("leaves the history keys to a Text Draft holding focus", async () => {
  await using h = await setup(false);
  const area = h.containerEl.appendChild(
    createTextDraftArea(
      document,
      { input: vi.fn(), finish: vi.fn(), resume: vi.fn() },
      editorApp(),
    ),
  );

  h.key({ key: "z", ctrlKey: true }, area);
  h.key({ key: "y", ctrlKey: true }, area);
  expect(h.stepped).toEqual([]);

  h.key({ key: "y", ctrlKey: true });
  expect(h.stepped).toEqual(["redo"]);
});
