import "obsidian";

// Private interfaces, read in Obsidian 1.13.7 through 1.14.4. Treat an absent
// registry member as unavailable.

declare global {
  /** Obsidian bundles Turndown as a global. */
  const TurndownService: typeof import("turndown");

  /** The factories of a window create detached elements in that window's document. */
  interface Window {
    createEl<K extends keyof HTMLElementTagNameMap>(
      tag: K,
      o?: DomElementInfo | string,
      callback?: (el: HTMLElementTagNameMap[K]) => void,
    ): HTMLElementTagNameMap[K];
    createDiv(
      o?: DomElementInfo | string,
      callback?: (el: HTMLDivElement) => void,
    ): HTMLDivElement;
    createSpan(
      o?: DomElementInfo | string,
      callback?: (el: HTMLSpanElement) => void,
    ): HTMLSpanElement;
    createFragment(callback?: (el: DocumentFragment) => void): DocumentFragment;
  }
}

declare module "obsidian" {
  interface Notice {
    addButton(text: string, callback: (evt: MouseEvent) => void): this;
    buttonContainerEl: HTMLElement | null;
  }
  interface FileSystemAdapter {
    /** Run it for a file written directly to disk, before a link to it is used. */
    reconcileInternalFile(normalizedPath: string): Promise<void>;
  }
  interface MarkdownPostProcessorContext {
    /** Replaces the source of its own code block, and Live Preview keeps the widget mounted. */
    replaceCode?: (code: string) => void;
  }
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
  interface PlatformInternals {
    hasPhysicalKeyboard: boolean;
  }
  interface PopoverSuggest<T> {
    suggestEl: HTMLElement;
    suggestions?: {
      forceSetSelectedItem?(at: number, event: Event | null): void;
    };
  }
  interface ItemView {
    titleEl: HTMLElement;
    close(): Promise<void>;
  }
  interface WorkspaceContainer {
    focus(): void;
  }
  interface TextFileView {
    /** `dirty` and `lastSavedData` are the boundaries of a three-way merge. */
    dirty: boolean;
    lastSavedData: string | null;
    loadFileInternal(file: TFile, clear: boolean): Promise<void>;
  }
  interface FileView {
    /** Lets a draft keep its view open before the first vault write. */
    allowNoFile: boolean;
  }
  interface Vault {
    getConfig(key: "readableLineLength"): boolean;
    /** The setting "Default location for new attachments": "/", "./", "./<folder>" or a folder path. */
    getConfig(key: "attachmentFolderPath"): string;
    /** Tries the exact path first, as the native folder creation does. */
    getAbstractFileByPathInsensitive(path: string): TAbstractFile | null;
  }
  interface Workspace {
    hoverLinkSources: Record<string, HoverLinkSource>;
    requestActiveLeafEvents: { run(): void };
    /** The view that also drives the navigation of the native Outline. */
    getActiveFileView(): FileView | null;
    /** Can give an empty object when no saved workspace is available. */
    readWorkspaceFile?(): Promise<unknown>;

    on<E extends import("../menu-events.ts").ZotLitMenuEvent>(
      name: E,
      callback: (
        menu: Menu,
        info: import("../menu-events.ts").ZotLitMenuEvents[E],
      ) => unknown,
      ctx?: unknown,
    ): EventRef;

    on(
      name: "quick-preview",
      callback: (file: TFile, source: string) => void,
      ctx?: unknown,
    ): EventRef;
  }
  interface MetadataCache {
    onCleanCache(callback: () => void): void;
    /** The paths that a Graph render can use. */
    getCachedFiles?(): string[];
    /** The distinct texts that Obsidian suggests for one Property, list entries included; it leaves out blank, multi-line and long texts. */
    getFrontmatterPropertyValuesForKey?(key: string): string[];
    /** The count of each hashtag. */
    getTags?(): Record<string, number>;
  }
  interface App {
    viewRegistry?: {
      getViewCreatorByType(
        type: string,
      ): ((leaf: WorkspaceLeaf) => View) | undefined;
    };
    embedRegistry?: Partial<EmbedRegistry>;
    metadataTypeManager?: Partial<MetadataTypeManager>;
  }
  interface MetadataTypeManager {
    /** Takes the name in any case. */
    getAssignedWidget(name: string): string | null;
    /** Gives the changed name in lowercase. */
    on(event: "changed", callback: (name: string) => void): EventRef;
    offref(ref: EventRef): void;
  }
  interface EmbedRegistry {
    /** Rejects an extension that is already registered. */
    registerExtension(extension: string, creator: EmbedCreator): void;
    unregisterExtension(extension: string): void;
    isExtensionRegistered(extension: string): boolean;
  }
  interface EmbedContext {
    app: App;
    containerEl: HTMLElement;
    linktext: string;
    sourcePath: string;
    /** Obsidian stops nesting after depth five. */
    depth: number;
    displayMode?: boolean;
  }
  interface EmbedComponent extends Component {
    /** Obsidian calls it after it attaches the component. */
    loadFile(): Promise<void> | void;
  }
  /** `null` gives the native file card. `subpath` is empty when the link has none. */
  type EmbedCreator = (
    context: EmbedContext,
    file: TFile,
    subpath: string,
  ) => EmbedComponent | null;
  interface GraphView extends ItemView {
    onOptionsChange?(): void;
    renderer?: GraphRenderer;
    dataEngine?: GraphEngine;
  }
  interface LocalGraphView extends FileView {
    renderer?: GraphRenderer;
    engine?: GraphEngine;
  }
  interface GraphEngine {
    app?: App;
    render?(): unknown;
    options?: GraphOptions;
    filterOptions?: GraphControlSection;
    colorGroupOptions?: GraphColorGroupSection;
    displayOptions?: GraphControlSection;
    setOptions?(options: GraphOptions): void;
    getOptions?(): GraphOptions;
    onOptionsChange?(): void;
    hoverPopover?: HoverPopover | null;
  }
  type GraphOptions = Record<string, unknown>;
  interface GraphControlSection {
    childrenEl: HTMLElement;
    optionListeners: Record<string, GraphOptionListener>;
    setDefaultOptions(): void;
  }
  interface GraphColorGroupSection {
    childrenEl: HTMLElement;
    getColoredQueries(): GraphColorGroup[];
    setColorQueries(queries: GraphColorGroup[]): void;
  }
  interface GraphColorGroup {
    query: string;
    color: GraphColor | null;
  }
  type GraphOptionListener = (value?: unknown) => unknown;
  interface GraphRenderer {
    nodes?: GraphDrawnNode[];
    onNodeClick?: GraphNodeCallback;
    onNodeRightClick?: GraphNodeCallback;
    setData?(data: GraphData): void;
    onNodeHover?: GraphNodeCallback;
    onNodeUnhover?: () => void;
    changed?(): void;
    containerEl?: HTMLElement;
    nodeLookup?: Record<string, { x: number; y: number } | undefined>;
    scale?: number;
    fTextShowMult?: number;
    panX?: number;
    panY?: number;
    links?: GraphLink[];
    getHighlightNode?(): GraphDrawnNode | null;
  }
  interface GraphLink {
    source: GraphDrawnNode;
    target: GraphDrawnNode;
    line?: GraphLinkSprite | null;
  }
  interface GraphDrawnNode {
    id: string;
    initGraphics?(): boolean;
    clearGraphics?(): void;
    getTextStyle?(): GraphTextStyle;
    text?: GraphTextDisplay | null;
  }
  interface GraphTextStyle {
    fontFamily: string | string[];
    fontSize: number;
    fontWeight?: string;
    fill: number | string;
    wordWrap?: boolean;
    align?: string;
  }
  interface GraphTextDisplay {
    x: number;
    y: number;
    alpha: number;
    visible: boolean;
    zIndex: number;
    eventMode: string;
    scale: { x: number; y: number; set(x: number, y?: number): void };
    parent: GraphTextContainer | null;
    destroy(options?: object): void;
    style?: GraphTextStyle;
  }
  interface GraphTextContainer extends GraphTextDisplay {
    updateTransform?(): void;
    addChild(child: GraphTextDisplay): unknown;
    removeChild(child: GraphTextDisplay): unknown;
  }
  interface GraphLinkSprite {
    tint: number;
  }
  type GraphNodeCallback = (evt: MouseEvent, id: string, type: string) => void;
  interface GraphData {
    nodes: Record<string, GraphDataNode>;
  }
  interface GraphDataNode {
    type: string;
    color?: GraphColor | null;
  }
  interface GraphColor {
    a: number;
    rgb: number;
  }

  interface App {
    appId: string;
    plugins: {
      plugins: Record<string, unknown>;
      manifests: Record<string, PluginManifest>;
      on(name: "changed", callback: () => unknown): EventRef;
      offref(ref: EventRef): void;
    };
    internalPlugins: {
      getEnabledPluginById(id: string): unknown;
    };
    setting: SettingsModal;
    commands: {
      executeCommandById(id: string): boolean;
      editorCommands: Record<string, Command>;
    };
    hotkeyManager: {
      getHotkeys(id: string): ExtendedHotkey[] | undefined;
      getDefaultHotkeys(id: string): ExtendedHotkey[] | undefined;
      printHotkeyForCommand(id: string): string;
    };
  }
  interface ExtendedHotkey extends Hotkey {
    code?: string;
  }

  interface SettingsModal extends Modal {
    activeTab: SettingTab | null;
    isOpen: boolean;
    getPopoutWindow(): Window | null;
    pageStack: { page: { pagePath?: readonly string[] } }[];
    searchIndex: SettingsSearchIndex;
    openTabById(id: string): SettingTab | null;
    openTab(tab: SettingTab): void;
    removeSettingTab(tab: SettingTab): void;
    navigateToSearchResult(
      group: Pick<SettingsSearchGroup, "tab" | "pagePath">,
      result?: Pick<SettingsSearchResult, "entry">,
    ): void;
    scrollToDefinition(tab: SettingTab, definition: SettingDefinition): void;
    getCurrentPageEl(): HTMLElement | undefined;
  }

  interface SettingsSearchIndex {
    tabs: SettingTab[];
    getEntries(): SettingsSearchEntry[];
    search(query: string): SettingsSearchGroup[];
  }

  interface SettingsSearchEntry {
    tab: SettingTab;
    definition: SettingDefinition;
    page?: SettingDefinitionPage;
    pagePath: string[];
  }

  interface SettingsSearchGroup {
    tab: SettingTab;
    page?: SettingDefinitionPage;
    pagePath: string[];
    tabNameMatch: SearchResult | null;
    results: SettingsSearchResult[];
    bestScore: number;
  }

  interface SettingsSearchResult {
    entry: SettingsSearchEntry;
    nameMatch: SearchResult | null;
    descMatch: SearchResult | null;
    score: number;
    matches: SearchMatches;
  }

  interface SettingDefinitionBase {
    id: string;
  }
  interface SettingDefinitionGroup {
    id: string;
  }
  interface SettingDefinitionPage {
    id: string;
  }

  interface SettingTab {
    id: string;
    name: string;
    getElementForDefinition(
      definition: SettingDefinition,
    ): HTMLElement | undefined;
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
  interface MenuItem {
    setSubmenu(): Menu;
  }
  interface Menu {
    addSections(sections: readonly string[]): this;
    scope: Scope;
  }
  interface Scope {
    handlers?: {
      modifiers: Modifier[] | null;
      key: string | null;
      func: (evt: KeyboardEvent) => boolean | void;
    }[];
    parent?: Scope;
  }
  interface SuggestModal<T> {
    chooser: { values: T[] | null; renderSuggestions(): void };
    onSelectedChange?(value: T, evt: MouseEvent | KeyboardEvent | null): void;
  }
  interface EditorSuggest<T> {
    suggestions: {
      useSelectedItem(evt: KeyboardEvent | MouseEvent): void;
      values: T[] | null;
      renderSuggestions(): void;
    };
    onSelectedChange?(value: T, evt: MouseEvent | KeyboardEvent | null): void;
    isOpen: boolean;
    trigger(editor: Editor, file: TFile | null, force: boolean): boolean;
  }
  enum PopoverState {
    Showing = 0,
    Shown = 1,
    Hiding = 2,
    Hidden = 3,
  }
  interface HoverPopover {
    targetEl: HTMLElement | null;
    onTarget: boolean;
    isFocused: boolean;
    setIsFocused(focused: boolean): void;
    timer: number;
    onMouseIn: (event: MouseEvent) => void;
    onMouseOut: (event: MouseEvent) => void;
    transition(): void;
    show(): void;
    position(): void;
    hide(): void;
    watchResize(el: HTMLElement): void;
    staticPos: Point | null;
  }
}
