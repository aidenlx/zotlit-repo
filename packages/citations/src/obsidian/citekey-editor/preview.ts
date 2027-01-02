import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import type { ChangeSet } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";

import type { CitationRange } from "./decorate.ts";

export const editorPreview = ViewPlugin.fromClass(
  class {
    current?: DocumentCitations;
    readonly blocks = new Set<() => void>();

    set(answer?: DocumentCitations) {
      if (this.current === answer) return;
      this.current = answer;
      for (const refresh of this.blocks) refresh();
    }

    destroy() {
      this.blocks.clear();
    }
  },
);

export type RenderPreview = (
  publish: (answer: DocumentCitations) => void,
) => void;

export function citationPreview(
  {
    cursor,
    paste,
    win,
  }: {
    cursor: number;
    paste?: ChangeSet;
    win: Pick<Window, "setTimeout" | "clearTimeout">;
  },
  publish: (answer: DocumentCitations) => void,
) {
  let head = cursor;
  let group: CitationRange | undefined;
  let render: RenderPreview | undefined;
  let due = false;
  let disposed = false;
  const timer = win.setTimeout(flush, 500);

  function flush() {
    due = true;
    if (!render) return;
    win.clearTimeout(timer);
    const start = render;
    render = undefined;
    start((next) => {
      if (!disposed) publish(next);
    });
  }

  function move(next: number) {
    head = next;
    if (group && (head < group.start || head > group.end)) flush();
  }

  return {
    move,
    parsed(groups: readonly CitationRange[], preview: RenderPreview) {
      render = preview;
      group = groups.find(({ start, end }) => start <= cursor && cursor <= end);
      paste?.invertedDesc.iterChangedRanges((from, to) => {
        if (
          groups.some(
            ({ start, end, source }) =>
              from <= start &&
              end <= to &&
              source.startsWith("[") &&
              source.endsWith("]"),
          )
        )
          due = true;
      });
      if (due) flush();
      else move(head);
    },
    [Symbol.dispose]() {
      disposed = true;
      win.clearTimeout(timer);
    },
  };
}
