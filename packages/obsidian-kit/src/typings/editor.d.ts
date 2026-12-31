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

  /** A block that Live Preview draws with the reading renderer: a table, a callout or an embed. */
  interface LivePreviewWidget {
    rows?: LivePreviewTableCell[][];
    /** Draws a dirty cell from its text and unloads what it held. */
    rerenderCell?(cell: LivePreviewTableCell): void;
    /** The class of a callout. */
    clazz?: string;
    /** The next editor update replaces a callout whose text differs from the text in the note. */
    text?: string;
    child?: {
      /** Only the embed of a note has it. */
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
