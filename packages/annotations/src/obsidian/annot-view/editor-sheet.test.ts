import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";

import { savesOnLeave } from "./editor-sheet.ts";
import { externalTextChange } from "./field-editor.ts";

import { stateEditor } from "#__fixtures__/annot-view/editor.ts";

it("saves on leaving only while the save is automatic and the editor writes", () => {
  expect(savesOnLeave({ manual: true, readOnly: false })).toBe(false);
  expect(savesOnLeave({ manual: false, readOnly: true })).toBe(false);
  expect(savesOnLeave({ manual: false })).toBe(true);
});

it("keeps the place of the selection when the text changes from outside, up to its new end", () => {
  const editor = stateEditor({
    doc: "one two three",
    selection: { anchor: 5, head: 11 },
    extensions: [history()],
  });

  editor.dispatch(externalTextChange(editor.state, "1 2 one")!);

  const { anchor, head } = editor.state.selection.main;
  expect({ anchor, head }).toEqual({ anchor: 5, head: 7 });
  expect(undo(editor)).toBe(false);
});

it("changes nothing for the text that the editor holds", () => {
  const state = EditorState.create({ doc: "one two" });
  expect(externalTextChange(state, "one two")).toBeNull();
});
