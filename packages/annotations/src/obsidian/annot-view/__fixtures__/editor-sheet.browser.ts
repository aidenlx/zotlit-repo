import type { EditorSheetStatus } from "#obsidian/annot-view/editor-sheet.ts";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";

import { textFieldWording } from "#obsidian/annot-view/card-controls.ts";
import { renderEditorSheet } from "#obsidian/annot-view/editor-sheet.ts";

const AUTOMATIC: EditorSheetStatus = {
  hint: null,
  manual: false,
  readOnly: false,
  saveDisabled: false,
};

export type SavesOnLeave = Readonly<
  Record<"failed" | "readOnly" | "automatic", number>
>;

export function run(): SavesOnLeave {
  const elsewhere = document.body.appendChild(document.createElement("button"));
  const failed = { ...AUTOMATIC, manual: true };
  let saves = 0;
  using sheet = renderEditorSheet(
    document.body.appendChild(document.createElement("div")),
    {
      app: editorApp(),
      surface: "card",
      field: textFieldWording("comment"),
      value: "",
      onSubmit: () => {},
      onCancel: () => {},
      onLeave: () => saves++,
    },
    failed,
  );
  const leave = (status: EditorSheetStatus) => {
    sheet.update(status);
    sheet.editor.view.focus();
    const before = saves;
    elsewhere.focus();
    return saves - before;
  };
  return {
    failed: leave(failed),
    readOnly: leave({ ...AUTOMATIC, readOnly: true, saveDisabled: true }),
    automatic: leave(AUTOMATIC),
  };
}
