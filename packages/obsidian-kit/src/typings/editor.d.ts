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
