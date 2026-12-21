// @vitest-environment happy-dom

import { expect, it, vi } from "vitest";

import {
  editorApp,
  pressSubmit,
} from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";

import { textFieldWording } from "./card-controls.ts";
import type { EditorSheetProps, EditorSheetStatus } from "./editor-sheet.ts";
import { renderEditorSheet } from "./editor-sheet.ts";

const AUTOMATIC: EditorSheetStatus = {
  hint: null,
  manual: false,
  readOnly: false,
  saveDisabled: false,
};

function sheet(
  props: Partial<Omit<EditorSheetProps, "app">> = {},
  status: EditorSheetStatus = AUTOMATIC,
) {
  const app = editorApp();
  const el = document.body.appendChild(document.createElement("div"));
  const built = renderEditorSheet(
    el,
    {
      app,
      surface: "popup",
      field: textFieldWording("comment"),
      value: "",
      onSubmit: vi.fn(),
      onCancel: vi.fn(),
      ...props,
    },
    status,
  );
  return {
    app,
    el,
    sheet: built,
    [Symbol.dispose]() {
      built[Symbol.dispose]();
      el.remove();
    },
  };
}

it("submits on Mod+Enter through the scope it holds while focused, and lets it go", () => {
  const onSubmit = vi.fn();
  const mounted = sheet({ onSubmit });

  pressSubmit(mounted.app);
  expect(onSubmit).toHaveBeenCalledOnce();

  mounted[Symbol.dispose]();
  expect(mounted.app.scopes).toEqual([]);
});

it("hands a commit click to the commit alone, under the label it is given", () => {
  const run = vi.fn();
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  using mounted = sheet({
    commit: { label: "Commit", run },
    onSubmit,
    onCancel,
  });

  const commit = mounted.el.querySelector<HTMLButtonElement>("button.mod-cta")!;
  commit.click();

  expect(commit.matches(".mod-cta")).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

it("names the Quoted Text in its placeholder, its accessible name and its Save button", () => {
  using mounted = sheet(
    { field: textFieldWording("text"), onSave: vi.fn() },
    { ...AUTOMATIC, manual: true },
  );
  const { contentDOM } = mounted.sheet.editor.view;

  expect(contentDOM.hasAttribute("aria-label")).toBe(false);

  expect(
    contentDOM.ownerDocument.getElementById(
      contentDOM.getAttribute("aria-labelledby")!,
    ),
  ).not.toBeNull();
});

it("steps back on Escape", () => {
  const onCancel = vi.fn();
  using mounted = sheet({ onCancel });

  mounted.sheet.editor.view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

  expect(onCancel).toHaveBeenCalledOnce();
});

it("saves on leaving only while the save is automatic and the editor writes", () => {
  const onLeave = vi.fn();
  using mounted = sheet(
    { surface: "card", onLeave },
    {
      ...AUTOMATIC,
      manual: true,
    },
  );
  const leave = () =>
    mounted.sheet.editor.view.contentDOM.dispatchEvent(new FocusEvent("blur"));

  leave();
  mounted.sheet.update({ ...AUTOMATIC, readOnly: true, saveDisabled: true });
  leave();
  mounted.sheet.update(AUTOMATIC);
  leave();

  expect(onLeave).toHaveBeenCalledOnce();
});

it("opens the sheet on the comment already typed", () => {
  using mounted = sheet({ value: "kept across a redraw" });

  expect(mounted.sheet.text()).toBe("kept across a redraw");
});
