// @vitest-environment happy-dom

import { expect, it, vi } from "vitest";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";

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
  app = editorApp(),
) {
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

it("keeps the place of the selection when the text changes from outside, up to its new end", () => {
  using mounted = sheet({ value: "one two three" });
  const { editor } = mounted.sheet;
  editor.view.contentDOM.blur();
  editor.view.dispatch({ selection: { anchor: 5, head: 11 } });

  editor.setText("1 2 one");

  const { anchor, head } = editor.view.state.selection.main;
  expect({ anchor, head }).toEqual({ anchor: 5, head: 7 });
});
