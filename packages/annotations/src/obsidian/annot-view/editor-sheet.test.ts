import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import { obsidianSetup, obsidianStandIn } from "@zotlit/pdf-reader/test/vite";

import type { SavesOnLeave } from "./__fixtures__/editor-sheet.browser.ts";
import { externalTextChange } from "./field-editor.ts";

import { stateEditor } from "#__fixtures__/annot-view/editor.ts";

/** `tokenClassNodeProp` stands only in the `@codemirror/language` that Obsidian ships. */
const obsidianLanguage: Plugin = {
  name: "obsidian-language",
  transform: (code, id) =>
    id.includes("/@codemirror/language/")
      ? `${code}\nexport const tokenClassNodeProp = undefined;`
      : null,
};

it("saves on leaving only while the save is automatic and the editor writes", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/editor-sheet.browser.ts",
  );
  const report = await runInElectron({
    entry,
    name: "editorSheetTrial",
    marker: "EDITOR_SHEET_RESULT",
    plugins: [obsidianSetup(entry), obsidianLanguage],
    alias: obsidianStandIn,
    focused: true,
  });

  expect(report).toEqual({
    failed: 0,
    readOnly: 0,
    automatic: 1,
  } satisfies SavesOnLeave);
}, 60_000);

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
