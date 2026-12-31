import type { Extension, StateEffect, TransactionSpec } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import type { EditorView, PluginValue } from "@codemirror/view";
import { ViewPlugin } from "@codemirror/view";
import type { MarkdownFileInfo } from "obsidian";
import { TFile, editorInfoField } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

type StartedPlugin = Extension & {
  create: (view: EditorView) => PluginValue;
};

const isViewPlugin = (extension: Extension): extension is StartedPlugin =>
  extension instanceof ViewPlugin && "create" in extension;

export interface NestedEditor {
  readonly state: EditorState;
  readonly effects: readonly StateEffect<unknown>[];
}

/**
 * Stands for the editor of an open table cell. It starts only a view plugin that
 * the host registers on its own, because the other ones need a DOM.
 */
export function openNestedEditor(
  registered: readonly Extension[],
  path: string,
): NestedEditor {
  const effects: StateEffect<unknown>[] = [];
  let state = EditorState.create({
    extensions: [
      editorInfoField.init(() =>
        stubService<MarkdownFileInfo>("MarkdownFileInfo", {
          file: Object.assign(new TFile(), { path }),
        }),
      ),
      registered,
    ],
  });
  const view = stubService<EditorView>("EditorView", {
    get state() {
      return state;
    },
    dispatch: (...specs: (TransactionSpec | readonly TransactionSpec[])[]) => {
      const transaction = state.update(...specs.flat());
      state = transaction.state;
      effects.push(...transaction.effects);
    },
  });
  for (const plugin of registered.filter(isViewPlugin)) plugin.create(view);
  return {
    get state() {
      return state;
    },
    effects,
  };
}
