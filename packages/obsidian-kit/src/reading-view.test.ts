import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { WorkspaceLeaf } from "obsidian";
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

/** A table and its cells, as Obsidian keeps them: only a dirty cell draws again. */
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

/** A callout. The editor makes a new one when no old one has the text of the note. */
class CalloutBlock extends LivePreviewBlock {
  readonly clazz = "cm-callout";
  text = "> [!note] [@doe2024]";
  readonly drawnWith: string;

  constructor(drawnWith: string) {
    super();
    this.drawnWith = drawnWith;
  }
}

/** A note embedded in the note. */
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

function livePreview(setting: () => string) {
  let blocks: LivePreviewBlock[] = [
    new TableBlock(setting),
    new CalloutBlock(setting()),
    new EmbedBlock(setting),
  ];
  const text = "> [!note] [@doe2024]";
  const decorations: Extension = EditorView.decorations.of(() =>
    Decoration.set(
      blocks.map((widget) => Decoration.widget({ widget }).range(0)),
    ),
  );
  const view = Object.assign(
    new MarkdownView(stubService<WorkspaceLeaf>("WorkspaceLeaf", {})),
    {
      editor: {
        cm: {
          state: EditorState.create({ extensions: decorations }),
          dispatch: () => {
            blocks = blocks.map((block) =>
              block instanceof CalloutBlock && block.text !== text
                ? new CalloutBlock(setting())
                : block,
            );
          },
        },
      },
    },
  );
  return { view, drawnWith: () => blocks.map((block) => block.drawnWith) };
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
