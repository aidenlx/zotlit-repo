import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Parser } from "@lezer/common";
import { vi } from "vitest";

export function documentFocus(): Disposable {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  return { [Symbol.dispose]: () => hasFocus.mockRestore() };
}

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

export function editorStates() {
  const waiters = new Set<{
    readonly ready: (state: EditorState) => boolean;
    readonly resolve: () => void;
  }>();
  return {
    extension: EditorView.updateListener.of((update) => {
      for (const waiter of waiters)
        if (waiter.ready(update.state)) {
          waiters.delete(waiter);
          waiter.resolve();
        }
    }),
    when: (view: EditorView, ready: (state: EditorState) => boolean) =>
      ready(view.state)
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.add({ ready, resolve })),
  };
}
