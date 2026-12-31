import type {
  EditorStateConfig,
  Transaction,
  TransactionSpec,
} from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import type { PluginValue, ViewUpdate } from "@codemirror/view";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import type { Parser } from "@lezer/common";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export function nodeNames(
  parser: Parser,
  source: string,
  { from = 0, to = source.length }: { from?: number; to?: number } = {},
): string[] {
  const names: string[] = [];
  parser.parse(source).iterate({
    from,
    to,
    enter(node) {
      if (node.from >= from && node.to <= to) names.push(node.name);
    },
  });
  return names;
}

/**
 * The transactions, focus and plugin updates of an EditorView, with no document.
 * It mounts only the `plugins` that a test names, because CodeMirror gives no way
 * to read the view plugins of a state.
 */
export function headlessEditor(
  config: EditorStateConfig,
  plugins: readonly ((view: EditorView) => PluginValue)[] = [],
) {
  let state = EditorState.create(config);
  let hasFocus = false;
  let notifiedFocus = false;
  let updating = false;
  let composing = false;
  let mounted: readonly PluginValue[] = [];

  const apply = (transactions: readonly Transaction[]) => {
    if (updating)
      throw new Error(
        "Calls to EditorView.update are not allowed while an update is in progress",
      );
    const startState = state;
    state = transactions.at(-1)?.state ?? state;
    const update = stubService<ViewUpdate>("ViewUpdate", {
      view,
      state,
      startState,
      transactions,
      docChanged: transactions.some(({ docChanged }) => docChanged),
      focusChanged: hasFocus !== notifiedFocus,
    });
    notifiedFocus = hasFocus;
    updating = true;
    try {
      for (const plugin of mounted) plugin.update?.(update);
    } finally {
      updating = false;
    }
  };
  const setFocus = (focused: boolean) => {
    hasFocus = focused;
  };
  const view: EditorView = stubService<EditorView>("EditorView", {
    get state() {
      return state;
    },
    get hasFocus() {
      return hasFocus;
    },
    get compositionStarted() {
      return composing;
    },
    focus: () => setFocus(true),
    dispatch: (
      ...specs: (Transaction | readonly Transaction[] | TransactionSpec)[]
    ) => apply([state.update(...(specs as TransactionSpec[]))]),
  });
  mounted = plugins.map((mount) => mount(view));

  return {
    view,
    text: () => state.doc.toString(),
    /** Moves the focus and, as CodeMirror does a moment later, tells the plugins. */
    setFocus(focused: boolean) {
      setFocus(focused);
      apply([]);
    },
    compose(on: boolean) {
      composing = on;
    },
    /** Types as the browser does: an input handler can take the text. */
    type(text: string) {
      const { from, to } = state.selection.main;
      const insert = () =>
        state.update({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          userEvent: "input.type",
        });
      if (
        !state
          .facet(EditorView.inputHandler)
          .some((handler) => handler(view, from, to, text, insert))
      )
        apply([insert()]);
    },
    press: (key: string) =>
      runScopeHandlers(
        view,
        { key, preventDefault() {} } as KeyboardEvent,
        "editor",
      ),
    [Symbol.dispose]() {
      for (const plugin of mounted) plugin.destroy?.();
    },
  };
}

export type HeadlessEditor = ReturnType<typeof headlessEditor>;
