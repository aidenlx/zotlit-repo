import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { EditorRange, WorkspaceLeaf } from "obsidian";
import { MarkdownView } from "obsidian";
import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { rerenderReadingViews } from "./reading-view.ts";

abstract class LivePreviewBlock extends WidgetType {
  abstract readonly drawnWith: unknown;
  toDOM(): HTMLElement {
    throw new Error("This test has no DOM");
  }
}

class TableBlock extends LivePreviewBlock {
  readonly rows;
  readonly #setting: () => string;

  constructor(setting: () => string) {
    super();
    this.#setting = setting;
    this.rows = [1, 2].map(() =>
      [1, 2].map(() => ({ dirty: false, drawnWith: setting() })),
    );
  }

  rerenderCell(cell: { dirty: boolean; drawnWith: string }): void {
    if (!cell.dirty) return;
    cell.drawnWith = this.#setting();
    cell.dirty = false;
  }

  get drawnWith() {
    return this.rows.map((row) => row.map((cell) => cell.drawnWith));
  }
}

class CalloutBlock extends LivePreviewBlock {
  readonly clazz = "cm-callout";
  text = "> [!note] [@doe2024]";
  readonly drawnWith: string;

  constructor(drawnWith: string) {
    super();
    this.drawnWith = drawnWith;
  }
}

class EmbedBlock extends LivePreviewBlock {
  drawnWith: string;
  readonly child;

  constructor(setting: () => string) {
    super();
    this.drawnWith = setting();
    const rerender = (full: boolean) => {
      if (full) this.drawnWith = setting();
    };
    this.child = { previewMode: { renderer: { rerender } } };
  }
}

interface Match {
  from: number;
  to: number;
}

const findMatch = "obsidian-search-match-highlight";

function livePreview(
  setting: () => string,
  { found = [], vimFound = [] }: { found?: Match[]; vimFound?: Match[] } = {},
) {
  let highlights = found;
  let blocks: LivePreviewBlock[] = [
    new TableBlock(setting),
    new CalloutBlock(setting()),
    new EmbedBlock(setting),
  ];
  const text = "> [!note] [@doe2024]";
  const update = () => {
    blocks = blocks.map((block) =>
      block instanceof CalloutBlock && block.text !== text
        ? new CalloutBlock(setting())
        : block,
    );
  };
  const marks = (matches: Match[]) =>
    matches.map(({ from, to }) =>
      Decoration.mark({ class: findMatch }).range(from, to),
    );
  const widgets = () =>
    blocks.flatMap((widget, line) =>
      highlights.some(({ from }) => from === line)
        ? []
        : [Decoration.widget({ widget }).range(line)],
    );
  const decorations = (): Extension => [
    EditorView.decorations.of(Decoration.set(marks(highlights))),
    EditorView.decorations.of(Decoration.set(widgets())),
    EditorView.decorations.of(() => Decoration.set(marks(vimFound))),
  ];
  const view = Object.assign(
    new MarkdownView(stubService<WorkspaceLeaf>("WorkspaceLeaf", {})),
    {
      editor: {
        cm: {
          get state() {
            return EditorState.create({
              doc: "tce",
              extensions: decorations(),
            });
          },
        },
        offsetToPos: (ch: number) => ({ line: 0, ch }),
        addHighlights: (
          ranges: EditorRange[],
          style: string,
          removeExisting = false,
        ) => {
          if (style !== findMatch) return;
          highlights = [
            ...(removeExisting ? [] : highlights),
            ...ranges.map(({ from, to }) => ({ from: from.ch, to: to.ch })),
          ];
          update();
        },
      },
    },
  );
  return {
    view,
    matches: () => highlights,
    drawnWith: () => blocks.map((block) => block.drawnWith),
  };
}

it("draws the blocks of Live Preview again: table cells, callouts and embedded notes", () => {
  let setting = "formatted";
  const { view, drawnWith } = livePreview(() => setting);

  setting = "source";
  rerenderReadingViews([view]);

  expect(drawnWith()).toEqual([
    [
      ["source", "source"],
      ["source", "source"],
    ],
    "source",
    "source",
  ]);
});

it("draws a table and a callout again that hold a match of the open find bar, and keeps the matches", () => {
  let setting = "formatted";
  const found = [
    { from: 0, to: 1 },
    { from: 1, to: 2 },
  ];
  const { view, matches, drawnWith } = livePreview(() => setting, {
    found,
  });

  setting = "source";
  rerenderReadingViews([view]);

  expect(drawnWith()).toEqual([
    [
      ["source", "source"],
      ["source", "source"],
    ],
    "source",
    "source",
  ]);
  expect(matches()).toEqual(found);
});

it("keeps the matches of a Vim search out of the find bar", () => {
  const { view, matches } = livePreview(() => "formatted", {
    vimFound: [{ from: 0, to: 1 }],
  });

  rerenderReadingViews([view]);

  expect(matches()).toEqual([]);
});
