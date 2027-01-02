import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface ViewStateResult {
    /** Run it after Obsidian assigns the group and hands over the ephemeral state. */
    done?: () => void;
  }
  interface ViewState {
    /** Back sets it, so that the change records no history entry. */
    popstate?: boolean;
  }
  interface HistoryEntry {
    title: string;
    icon: string;
    state: ViewState;
    eState: Record<string, unknown>;
  }
  interface LeafHistory {
    readonly backHistory: readonly HistoryEntry[];
    readonly forwardHistory: readonly HistoryEntry[];
  }
  interface WorkspaceLeaf {
    getHistoryState(): HistoryEntry;
    serialize(): Record<string, unknown>;
    /** Refreshes the tab title and tooltip, apart from the content header. In a handoff, run it after `done`. */
    updateHeader(): void;
    /** A history entry is the view descriptor and the ephemeral state together. */
    recordHistory(state: unknown): void;
    /** Closes the view and opens it again with the same state. */
    rebuildView(): Promise<void>;
    /** Back pops the last entry of `backHistory` and shows it with `popstate`. */
    history: LeafHistory & {
      serialize(): LeafHistory;
      deserialize(saved: LeafHistory): void;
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
  /** The view of a canvas file. */
  interface CanvasView extends View {
    readonly canvas: { readonly nodes?: ReadonlyMap<string, CanvasNode> };
  }
  interface CanvasNode {
    /** For a card of a note, also the container of its embed. */
    readonly contentEl?: HTMLElement;
    /** Only a card of a file has it. Empty for the whole file. */
    readonly subpath?: string;
  }
  interface ItemView {
    titleEl: HTMLElement;
    close(): Promise<void>;
  }
  interface WorkspaceContainer {
    focus(): void;
  }
  interface HoverPopover {
    /** Only a page preview has it. */
    readonly embed?: {
      readonly containerEl?: HTMLElement;
      /** Empty for the whole file. */
      readonly subpath?: string;
    };
  }
  interface Workspace {
    deserializeLayout(
      layout: Record<string, unknown>,
      side: string | null,
    ): Promise<WorkspaceItem | null>;
    /** The pointer is on a link. A page preview can follow, also later when the user presses Mod. */
    on(
      name: "hover-link",
      callback: (link: { hoverParent: HoverParent }) => unknown,
      ctx?: unknown,
    ): EventRef;
    hoverLinkSources: Record<string, HoverLinkSource>;
    requestActiveLeafEvents: { run(): void };
    /** The view that also drives the navigation of the native Outline. */
    getActiveFileView(): FileView | null;
    /** Can give an empty object when no saved workspace is available. */
    readWorkspaceFile?(): Promise<unknown>;
    /** Obsidian refuses an `obsidian://` link whose action is not in `handlers`. */
    readonly protocolHandler?: {
      readonly handlers: Pick<ReadonlyMap<string, unknown>, "has">;
    };
  }
}
