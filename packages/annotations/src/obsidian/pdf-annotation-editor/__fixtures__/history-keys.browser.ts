import { Scope } from "obsidian";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { dispatchKey } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";

import { mountCardHistoryKeys } from "#obsidian/annot-view/history.ts";
import { mountReaderKeymap } from "#obsidian/pdf-annotation-editor/reader-keymap.ts";

type Press = "surface" | "held" | "textarea" | "editor" | "body" | "outside";

export type HistoryKeysReport = Readonly<
  Record<
    "reader" | "cards",
    Readonly<Record<Press, { readonly steps: number; readonly taken: boolean }>>
  >
>;

export function run(): HistoryKeysReport {
  const surface = document.body.appendChild(document.createElement("div"));
  surface.className = "zt-annot-card";
  const textarea = surface.appendChild(document.createElement("textarea"));
  const editor = surface.appendChild(document.createElement("div"));
  editor.contentEditable = "true";
  const outside = document.body.appendChild(document.createElement("div"));
  const targets = { surface, textarea, editor, body: document.body, outside };

  let steps = 0;
  const step = () => {
    steps++;
  };
  const view = { scope: null as Scope | null, app: editorApp() };
  mountReaderKeymap(
    view,
    {
      undo: step,
      redo: step,
      escape: () => false,
      copy: () => false,
      selectAll: () => false,
    },
    { isMacOS: false },
  );
  const cards = new Scope();
  mountCardHistoryKeys(cards, step, { isMacOS: false });

  const pressIn = (scope: Scope) => {
    const press = (target: HTMLElement, repeat = false) => {
      const before = steps;
      const event = dispatchKey(
        scope,
        { key: "z", ctrlKey: true, repeat },
        target,
      );
      return { steps: steps - before, taken: event.defaultPrevented };
    };
    return {
      surface: press(targets.surface),
      held: press(targets.surface, true),
      textarea: press(targets.textarea),
      editor: press(targets.editor),
      body: press(targets.body),
      outside: press(targets.outside),
    };
  };
  return { reader: pressIn(view.scope!), cards: pressIn(cards) };
}
