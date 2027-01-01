import { EditorState, Transaction } from "@codemirror/state";
import type { EditorStateConfig, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { ViewUpdate } from "@codemirror/view";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export function stateEditor(
  config: EditorStateConfig,
  win = new EventTarget(),
): EditorView {
  let state = EditorState.create(config);
  let connected = true;
  const dom = stubService<HTMLElement>("HTMLElement", {
    get isConnected() {
      return connected;
    },
    ownerDocument: stubService<Document>("Document", {
      defaultView: win as Document["defaultView"],
    }),
    remove() {
      connected = false;
    },
  });
  function posAtCoords(
    coords: { x: number; y: number },
    precise: false,
  ): number;
  function posAtCoords(coords: { x: number; y: number }): number | null;
  function posAtCoords(): number | null {
    return null;
  }
  return stubService<EditorView>("EditorView", {
    get state() {
      return state;
    },
    dom,
    posAtCoords,
    dispatch(
      ...inputs: readonly (
        | Transaction
        | TransactionSpec
        | readonly Transaction[]
      )[]
    ) {
      for (const input of inputs.flat()) {
        const transaction =
          input instanceof Transaction ? input : state.update(input);
        state = transaction.state;
        for (const listener of state.facet(EditorView.updateListener))
          listener({ state } as ViewUpdate);
      }
    },
    destroy() {
      connected = false;
    },
  });
}
