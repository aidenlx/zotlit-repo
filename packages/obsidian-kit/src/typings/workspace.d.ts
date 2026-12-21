import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.15.1; see README.md for source locations and guards.

declare module "obsidian" {
  interface ViewStateResult {
    /** Run it after Obsidian assigns the group and hands over the ephemeral state. */
    done?: () => void;
  }
  interface ViewState {
    /** Back sets it, so that the change records no history entry. Read in Obsidian 1.15.1. */
    popstate?: boolean;
  }
  interface WorkspaceLeaf {
    /** Refreshes the tab title and tooltip, apart from the content header. In a handoff, run it after `done`. */
    updateHeader(): void;
    /** A history entry is the view descriptor and the ephemeral state together. */
    recordHistory(state: unknown): void;
    /** Back pops the last entry of `backHistory` and shows it with `popstate`. Read in Obsidian 1.15.1. */
    history: {
      readonly backHistory: readonly unknown[];
      back(): Promise<void>;
    };
    /** A handoff of a view keeps the serialized id, group and pin. */
    id: string;
    group: string | null;
    pinned: boolean;
    _empty?: EmptyView;
  }
  interface EmptyView {
    getViewType(): string;
    /** Obsidian builds the actions again on each open. */
    actionListEl: HTMLElement;
    onOpen(): Promise<void>;
  }
  interface ItemView {
    titleEl: HTMLElement;
    close(): Promise<void>;
  }
  interface WorkspaceContainer {
    focus(): void;
  }
  interface Workspace {
    hoverLinkSources: Record<string, HoverLinkSource>;
    requestActiveLeafEvents: { run(): void };
    /** The view that also drives the navigation of the native Outline. */
    getActiveFileView(): FileView | null;
    /** Can give an empty object when no saved workspace is available. */
    readWorkspaceFile?(): Promise<unknown>;

    on(
      name: "quick-preview",
      callback: (file: TFile, source: string) => void,
      ctx?: unknown,
    ): EventRef;
  }
}
