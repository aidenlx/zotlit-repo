import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface MarkdownPostProcessorContext {
    /** Replaces the source of its own code block, and Live Preview keeps the widget mounted. */
    replaceCode?: (code: string) => void;
    /** The scroll box of the editor in Live Preview, and the sizer of the sections in Reading view: one element for all blocks of the note in one pane. */
    containerEl?: HTMLElement;
  }

  interface LivePreviewWidget {
    rows?: LivePreviewTableCell[][];
    /** Draws a dirty cell from its text and unloads what it held. */
    rerenderCell?(cell: LivePreviewTableCell): void;
    clazz?: string;
    /** An editor update replaces a callout whose text differs from the text in the note. */
    text?: string;
    child?: {
      previewMode?: { renderer: { rerender(full: boolean): void } };
    };
  }
  interface LivePreviewTableCell {
    dirty: boolean;
  }

  interface ClickableToken {
    type: string;
    text: string;
    start: EditorPosition;
    end: EditorPosition;
  }
  interface Editor {
    /** Resolves the token from its position. */
    getClickableTokenAt(pos: EditorPosition): ClickableToken | null;
    cm: import("@codemirror/view").EditorView;
    /** Marks the ranges with a class, and first removes the marks of that class when `replace` is set. */
    addHighlights(
      ranges: EditorRange[],
      style: string,
      replace?: boolean,
    ): void;
  }
  interface MarkdownView {
    /** Present in reading mode too; `getMode()` tells the mode. */
    editMode?: MarkdownEditView;
  }
  interface MarkdownEditView {
    triggerClickableToken(
      token: ClickableToken,
      newLeaf: boolean | PaneType,
    ): void;
  }
}
