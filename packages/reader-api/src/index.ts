import type { PaneType, TFile, View } from "obsidian";

export const READER_CSS_PARTS = ["root", "scroller"] as const;

export type ReaderCssPart = (typeof READER_CSS_PARTS)[number];

export interface ReaderApi {
  readonly pdfjsBuild: string;
  readonly viewType: string;
  addExtension(extension: ReaderExtension<ReaderHostContext>): () => void;
  open(file: TFile, options?: OpenOptions): Promise<"opened" | "file-missing">;
  openSource(
    source: DocumentSource,
    options?: OpenOptions,
  ): Promise<PdfReader | null>;
  /**
   * Opens a view of a source whose file its owner's `SourceResolver` gives
   * once the view is open: the view shows a loading state at once. Resolves
   * whether a view shows it.
   */
  openPending(source: PendingSource, options?: OpenOptions): Promise<boolean>;
  readerOf(view: View | null | undefined): PdfReader | null;
  loadDocument(
    source: DocumentSource,
    options?: LoadOptions,
  ): Promise<HeadlessDocument>;
  onClose(listener: () => void): () => void;
  routeEmbeds(route: (file: TFile, subpath: string) => boolean): () => void;
  addSourceResolver(resolver: SourceResolver): () => void;
  /**
   * Gives the address that a copied link to a PDF outside the vault opens.
   * `subpath` names the place as `OpenOptions.subpath` does. For null, the
   * reader offers no link to that place.
   */
  addressLinks(
    address: (pdf: ShownPdf, subpath: string) => string | null,
  ): () => void;
}

export type ShownPdf =
  | { readonly file: TFile }
  | { readonly source: ReaderSourceContext["source"] };

/** `outdated` names the plugin that the user updates. */
export interface RefuseReason {
  readonly outdated: "client" | "reader";
}

export interface ConnectRequest {
  readonly client: string;
  readonly major: number;
  readonly minor: number;
  accept(api: ReaderApi): void;
  refuse(reason: RefuseReason): void;
}

export interface OpenOptions {
  /**
   * The place that the document opens at, such as `#page=3`. With
   * `#page=3&exact=…&prefix=…&suffix=…`, the reader finds that text and
   * highlights its sentence, with that text stronger. `end-page`, `at` (the
   * share of the page text before that text, from 0 to 1) and `md5` (the
   * first 8 characters of the MD5 of the PDF that the text was read from)
   * tell which copy of the text to open. When a subpath has an
   * `md5` and the MD5 of the open PDF is another one or is not known, the
   * reader looks through the whole PDF, and lets the user choose when `prefix`
   * and `suffix` fit more than one place.
   */
  readonly subpath?: string;
  readonly pane?: PaneType | boolean;
  readonly active?: boolean;
}

export interface LoadOptions {
  // zotlit-check-disable-next-line secret-at-source -- the contract crosses to the other plugin, which has its own Effect, so it carries a plain value
  readonly password?: string;
  readonly signal?: AbortSignal;
  readonly ownerDocument?: Document;
}

export interface WholeDocumentSource {
  readonly kind?: "whole";
  readonly key: string;
  readonly name: string;
  /** The MD5 of the PDF, when the owner knows it: see `OpenOptions.subpath`. */
  readonly md5?: string;
  readonly owner?: string;
  /** The owner's name as the researcher knows it, such as "ZotLit": a restored source view names it while it waits. */
  readonly ownerName?: string;
  read(signal: AbortSignal): Promise<Uint8Array>;
  watch?(onChange: () => void): () => void;
}

export interface RangedDocumentSource {
  readonly kind: "ranged";
  readonly key: string;
  readonly name: string;
  /** The MD5 of the PDF, when the owner knows it: see `OpenOptions.subpath`. */
  readonly md5?: string;
  readonly owner?: string;
  /** The owner's name as the researcher knows it, such as "ZotLit": a restored source view names it while it waits. */
  readonly ownerName?: string;
  readonly size: number;
  read(
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
}

export type DocumentSource = WholeDocumentSource | RangedDocumentSource;

/**
 * The `reason` of the error with which `RangedDocumentSource.read` rejects.
 * A rejection with another reason, or with none, counts as `failed`.
 * `stalled`: the network stopped sending the bytes of the read.
 * After `offline` and `failed`, a source view reads the range once more at once
 * before it offers Try again.
 */
export type SourceReadFailure =
  | "offline"
  | "failed"
  | "changed"
  | "gone"
  | "refused"
  | "stalled";

/**
 * The error with which `SourceResolver.resolve` rejects when its owner has no
 * source for the key now. `message` is the text that the source view shows,
 * in the user's language.
 */
export interface SourceRefusal {
  readonly reason: string;
  readonly message: string;
}

/** A source that `openPending` opens before its owner has its file. */
export interface PendingSource {
  readonly key: string;
  readonly name: string;
  readonly owner: string;
  readonly ownerName?: string;
}

/**
 * How far a resolver has come. `from` names the place the file comes from
 * as the researcher knows it, such as "ZotLit Cloud"; `total` is the size of
 * the whole download when the resolver knows it. A progress with no `from`
 * says that the first reads of the file are on the device. `held` counts the
 * bytes of the file that the open holds, those of its reads in flight
 * included.
 */
export interface SourceProgress {
  readonly from?: string;
  readonly received: number;
  readonly total?: number;
  readonly held?: number;
}

/**
 * Gives the source of a key: for a view that `openPending` opened, when a
 * source view of a source with this `owner` comes back after a restart, after
 * Back or Forward, and when a read of it fails with `changed`. A resolver may
 * report its `progress`, which the view shows while it waits.
 * After its answer and until the first page is drawn, the view shows the
 * `held` of a progress in place of its own count of the reads that ended,
 * and keeps its own count for a progress with no `held`.
 */
export interface SourceResolver {
  readonly owner: string;
  resolve(
    key: string,
    signal: AbortSignal,
    progress?: (progress: SourceProgress) => void,
  ): Promise<DocumentSource>;
  /**
   * Ends a view of this owner's source whose Stop the person pressed while it
   * loads: the owner gives the tab back to what it showed before, or closes
   * it. With no `stop`, the Reader closes the tab.
   */
  stop?(key: string, view: View): void;
}

export interface PageViewport {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly rotation: number;
  readonly userUnit: number;
  readonly viewBox: number[];
  readonly transform: number[];
  convertToViewportPoint(x: number, y: number): number[];
  clone(options?: {
    scale?: number;
    rotation?: number;
    offsetX?: number;
    offsetY?: number;
    dontFlip?: boolean;
  }): PageViewport;
}

export interface RenderTask {
  readonly promise: Promise<void>;
  cancel(): void;
  onContinue?: unknown;
  /** True when a picture did not decode and pdf.js painted a version with less than one pixel for each drawn pixel. Read it after `promise`. */
  readonly isBlurredByErrors: boolean;
}

export interface PdfPage {
  readonly view: number[];
  readonly rotate: number;
  readonly userUnit: number;
  getViewport(options: {
    scale: number;
    rotation?: number;
    offsetX?: number;
    offsetY?: number;
    dontFlip?: boolean;
  }): PageViewport;
  render(options: {
    canvas: HTMLCanvasElement | null;
    canvasContext?: CanvasRenderingContext2D;
    viewport: PageViewport;
    intent?: string;
  }): RenderTask;
  getTextContent(options: {
    readonly includeChars: boolean;
    readonly includeMarkedContent?: boolean;
  }): Promise<TextContent>;
  getStructTree(): Promise<StructTreeNode | null>;
  getAnnotations(options: {
    readonly intent: "display";
  }): Promise<PdfAnnotation[]>;
  cleanup(): boolean;
}

export interface TextChar {
  readonly c: string;
  readonly u: string;
  readonly rect: number[];
  readonly fontSize: number;
  readonly fontName: string;
  /** Only for a font that is not in the PDF file. */
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly rotation: number;
  readonly baseline: number;
  /** The text rendering mode of the PDF file, from 0 to 7. */
  readonly renderingMode: number;
  /** The page does not show the character: it is outside the clipping path or outside the view. */
  readonly clipped: boolean;
  /** The text rise in points of the page, which `rect` and `baseline` do not contain. */
  readonly rise: number;
}

export interface TextItem {
  readonly str: string;
  readonly chars?: TextChar[] | undefined;
}

export interface TextMarkedContent {
  readonly type: string;
  readonly id: string;
}

export interface TextContent {
  readonly items: (TextItem | TextMarkedContent)[];
}

export interface StructTreeContent {
  readonly type: string;
  readonly id: string;
}

export interface StructTreeNode {
  readonly role: string;
  readonly children: (StructTreeNode | StructTreeContent)[];
}

export interface PdfAnnotation {
  readonly subtype?: string;
  readonly rect: number[];
  readonly dest?: unknown;
  readonly url?: string;
}

export interface OutlineItem {
  readonly title: string;
  readonly dest: string | unknown[] | null;
  readonly items: OutlineItem[];
}

export interface PageReference {
  num: number;
  gen: number;
}

export interface DocumentProxy {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  getPageLabels(): Promise<string[] | null>;
  getMarkInfo(): Promise<unknown>;
  getOutline(): Promise<OutlineItem[] | null>;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: PageReference): Promise<number>;
}

export interface ReaderDocument {
  readonly proxy: DocumentProxy;
  /** The document that has the fonts of this PDF. Text is right only in a canvas that this document makes. */
  readonly ownerDocument: Document;
  readonly fingerprint: string;
  readonly key: string;
  current(): boolean;
  bytes(): Promise<Uint8Array | null>;
  page(pageIndex: number): Promise<PdfPage | null>;
  textContent(pageIndex: number): Promise<TextContent | null>;
}

export type HeadlessDocument = ReaderDocument & AsyncDisposable;

export interface Observable<T> {
  get(): T;
  subscribe(listener: (value: T, previous: T) => void): () => void;
}

export type SurfaceKind = "view" | "embed" | "hover" | "canvas" | "static";

export type PdfRect = readonly [number, number, number, number];

export interface PageBox {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
}

export interface ReaderPage {
  readonly pageIndex: number;
  readonly div: HTMLDivElement;
  readonly viewport: PageViewport;
  readonly textLayer: HTMLElement | null;
  readonly rendered: boolean;
  /** The layer belongs to one extension: another one can use the same `id`. */
  layer(
    id: string,
    options?: { readonly order?: "above-text" | "below-text" },
  ): HTMLElement;
  toBox(rect: PdfRect): PageBox;
}

export interface ReaderSubpath {
  readonly raw: string;
  readonly page: number | null;
  readonly params: ReadonlyMap<string, string>;
}

export interface ReaderState {
  readonly status: "loading" | "password" | "ready" | "failed";
  readonly pageIndex: number;
  readonly pageCount: number;
}

export type NavigationTarget =
  | string
  | {
      readonly pageIndex: number;
      readonly top?: number;
      readonly left?: number;
      /** Finish a subpath that already moved to the page, without a second history step. */
      readonly continuation?: boolean;
    }
  | { readonly dest: string };

export type NavigateOutcome =
  | "shown"
  | "no-document"
  | "out-of-range"
  | "unknown-destination"
  | "superseded";

export type PageChangeCause = "restore" | "navigate" | "user";

/** `top` is the y value of the top of the heading in PDF user space, or null for the top of the page. */
export interface OfferedOutlineItem {
  readonly title: string;
  readonly pageIndex: number;
  readonly top: number | null;
  readonly items: readonly OfferedOutlineItem[];
}

export interface ReaderEvents {
  ready: (event: {
    readonly document: ReaderDocument;
    readonly first: boolean;
  }) => void;
  "page-rendered": (event: { readonly page: ReaderPage }) => void;
  /** The reader's tab is hidden and the reader has loaded its first page as far as it can, so it draws that page when the tab is shown. */
  waiting: (event: { readonly pageIndex: number }) => void;
  "page-change": (event: {
    readonly pageIndex: number;
    readonly previous: number;
    readonly cause: PageChangeCause;
  }) => void;
  subpath: (event: { readonly subpath: ReaderSubpath }) => void;
}

/** `rects` and `text` are as Zotero stores them in an annotation. */
export interface SelectedPageText {
  readonly pageIndex: number;
  readonly rects: readonly PdfRect[];
  readonly text: string;
}

export interface SelectedText {
  readonly text: string;
  /** Empty for text that has no place on the characters of the page, so it cannot be marked. */
  readonly pages: readonly SelectedPageText[];
}

/**
 * `"adjusting"` while the user changes which words are chosen: they come when
 * the change ends. Null while nothing is chosen, and while a finger or a mouse
 * starts to choose other words in the reader's own selection.
 */
export type TextSelectionState = SelectedText | "adjusting" | null;

export interface ReaderTextSelection extends Observable<TextSelectionState> {
  clear(): void;
  /** Chooses the whole text of a page that is on the screen. */
  choosePage(pageIndex: number): void;
}

/** `"narrow"` has one bar and sheets, as on a phone. `"wide"` has the rail and the sidebar beside the paper. */
export type ReaderForm = "narrow" | "wide";

/** Its listeners end with the unmount. */
export interface ContentFrame {
  readonly form: Observable<ReaderForm>;
  /** False while the node is mounted but hidden, such as behind another sidebar tab. */
  readonly shown: Observable<boolean>;
}

export interface MountedContent {
  /** The reader calls it before it removes the container. */
  unmount(): void;
  /**
   * Saves the words that the user typed and did not save. Null for a node with
   * nothing to type in. The reader calls it once before each unmount. Before it
   * closes or moves the node, it waits for the save for one second at most, and a
   * slower save goes on after the unmount. When the reader itself closes, or the
   * extension replaces the node, takes it back, fails or disconnects, the save
   * starts and the unmount comes at once.
   */
  readonly save: (() => void | Promise<void>) | null;
}

/**
 * The reader makes `container` in its own document. When the view moves to
 * another window, the reader unmounts the node, then calls `mount` again with a
 * container in the new document.
 */
export interface ContentNode {
  /** In one contribution, the reader mounts a node in one place at a time. */
  mount(container: HTMLElement, frame: ContentFrame): MountedContent;
}

/** `icon` is the name of an icon of Obsidian. */
export interface ReaderAction {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  /** Why the action is not available now. Null when it is. */
  readonly blocked: string | null;
  /** `from` is the control that the user pressed, such as to open a menu beside it. */
  run(from: HTMLElement): void | Promise<void>;
}

/** At most one tool is in the user's hand. The reader keeps which one, and tells it with `held`. */
export interface ReaderTool {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  /** Why the tool is not available now. Null when it is. */
  readonly blocked: string | null;
  /** The CSS color that the tool marks with. */
  readonly color: string | null;
  /** The body of the tool's panel, such as its colors and sizes. */
  readonly options: ContentNode | null;
  /**
   * True when the user takes the tool, false when it is put down, such as for
   * Escape, for Done or for another tool. The reader puts one tool down before it
   * gives the next. A tool that takes a press on a page prevents the default of
   * its `pointerdown`, and the reader then opens nothing for that press.
   */
  held(on: boolean): void | Promise<void>;
}

/** The reader shows `value` as it is given: the extension answers `set` with a `replace`. */
export interface DisplaySetting {
  readonly id: string;
  readonly name: string;
  readonly value: boolean;
  set(value: boolean): void | Promise<void>;
}

export interface ReaderColor {
  /** A CSS color. */
  readonly value: string;
  readonly name: string;
}

export interface MessageAction {
  readonly name: string;
  run(): void | Promise<void>;
}

export interface SelectionAction {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  /** Why the action is not available now. Null when it is. */
  readonly blocked: string | null;
  /** The key that runs the action while words are selected, as in `KeyboardEvent.key`. */
  readonly key: string | null;
  /** The reader ends the selection, and gives it back when the answer is false. */
  run(words: SelectedText): Promise<boolean>;
}

export interface MadeMark {
  recolor(color: ReaderColor): void | Promise<void>;
  /** Lets the user write a comment on the mark. */
  comment(): void | Promise<void>;
}

export interface ReadyMarks {
  readonly kind: "ready";
  /** In the order of the keys 1 to 8. */
  readonly colors: readonly ReaderColor[];
  readonly recent: readonly ReaderColor[];
  /** The color of the next mark. */
  readonly color: ReaderColor;
  /**
   * Null when it made no mark. The next color or comment of the user goes to this
   * mark, also after a `replace`. The reader drops an answer that comes after the
   * contribution ends or the document closes.
   */
  mark(words: SelectedText, color: ReaderColor): Promise<MadeMark | null>;
  /** Marks the words and lets the user write a comment. */
  comment(words: SelectedText): void | Promise<void>;
}

/** The reader shows `reason` in place of the colors. The user can still copy the words. */
export interface BlockedMarks {
  readonly kind: "blocked";
  readonly reason: string;
  readonly action: MessageAction | null;
}

export interface SelectionActions {
  readonly marks: ReadyMarks | BlockedMarks;
  readonly actions: readonly SelectionAction[];
}

/** `rects` are in PDF user space. */
export interface PageRects {
  readonly pageIndex: number;
  readonly rects: readonly PdfRect[];
}

/** The reader shows one card at a time. A later card closes the one before. */
export interface ReaderCard {
  /** The accessible name of the card. */
  readonly name: string;
  /** What the card is about, on each of its pages. When empty, the card stands at the edge of the reader. */
  readonly target: readonly PageRects[];
  readonly body: ContentNode;
  /** Runs after the reader closed the card, such as for Escape or for another card. Not when the reader itself closes. */
  closed(): void | Promise<void>;
}

/**
 * The reader shows one message at a time, in the order in which they came, and
 * only while nothing else is open, such as a card.
 */
export interface ReaderMessage {
  readonly text: string;
  readonly action: MessageAction | null;
  /** What the message is about. When empty, the message stands at the edge of the reader. */
  readonly target: readonly PageRects[];
  /** Runs after the reader closed the message, such as when its time is over. Not when the reader itself closes. */
  closed(): void | Promise<void>;
}

/** What the reader marks in the picture of a page, in a CSS color. */
export interface ThumbnailMark extends PageRects {
  readonly color: string;
}

export interface SidebarTab {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  /** The letter that opens the tab. */
  readonly key: string | null;
  readonly content: ContentNode;
  readonly thumbnailMarks: readonly ThumbnailMark[];
}

/** One line for all that needs the user now. */
export interface NeedLine {
  /**
   * An id for each thing that needs the user. After the user closes the line, it
   * comes back when an id is added, also one that was there at the close, went
   * away and came again.
   */
  readonly needs: readonly [string, ...string[]];
  readonly text: string;
  readonly action: MessageAction;
}

export interface SearchQuery {
  readonly text: string;
  readonly caseSensitive: boolean;
  readonly entireWord: boolean;
  readonly matchDiacritics: boolean;
}

export interface SearchRow {
  readonly id: string;
  /** What the row is, for a screen reader, such as "Comment". */
  readonly label: string;
  readonly text: string;
  /** Where the words of the query are in `text`. */
  readonly matches: readonly (readonly [start: number, end: number])[];
  readonly color: ReaderColor | null;
  /** The place that the row opens. */
  readonly target: PageRects;
}

export interface SearchProvider {
  readonly id: string;
  /** The heading of its results. */
  readonly name: string;
  /**
   * The reader aborts `signal` and drops the answer when the query changes, the
   * document closes or the provider is replaced. After a `replace`, it asks again.
   */
  search(
    query: SearchQuery,
    signal: AbortSignal,
  ): Promise<readonly SearchRow[]>;
}

/**
 * What an extension adds to the reader, by the name that `PdfReader.contribute`
 * takes. The extension gives data and content nodes, and the reader draws the
 * controls. Each text is in the user's language. In one extension, an `id` is
 * unique in its kind: `contribute` and `replace` throw for a second one.
 */
export interface ReaderContributions {
  readonly tools: readonly ReaderTool[];
  readonly commands: readonly ReaderAction[];
  readonly "view-actions": readonly ReaderAction[];
  readonly "display-settings": readonly DisplaySetting[];
  readonly selection: SelectionActions;
  readonly card: ReaderCard;
  readonly message: ReaderMessage;
  readonly "sidebar-tab": SidebarTab;
  readonly need: NeedLine;
  readonly search: SearchProvider;
}

export interface ContributeOptions {
  /** The kinds of view that the contribution appears in. `["view"]` when absent. */
  readonly kinds?: readonly SurfaceKind[];
  /**
   * The place among the contributions of the same kind, lowest first. 0 when
   * absent. Equal numbers stand by the id of their extension, then in the order in
   * which it added them. A card and a message do not use it.
   */
  readonly order?: number;
}

/**
 * Its dispose takes the contribution back. After that, and after the reader
 * took the contribution away, `replace` does nothing.
 */
export interface Contribution<T> extends Disposable {
  /** Gives the whole value again. A `ContentNode` stays mounted when the new value has the same object. */
  replace(value: T): void;
}

export interface ToolsContribution extends Contribution<readonly ReaderTool[]> {
  /**
   * Asks the reader to put down the tool of this contribution that is in the
   * user's hand, such as when the right to write goes. The reader then calls
   * `held(false)`. Does nothing when no tool of this contribution is in the hand.
   */
  putDown(): void;
}

export interface PaperInView {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface PdfReader {
  readonly kind: SurfaceKind;
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly state: Observable<ReaderState>;
  readonly document: Observable<ReaderDocument | null>;
  readonly textSelection: ReaderTextSelection;
  pageAt(pageIndex: number): ReaderPage | null;
  renderedPages(): readonly ReaderPage[];
  navigate(target: NavigationTarget): Promise<NavigateOutcome>;
  /**
   * Scrolls the pages down by this number of pixels at once, or up when it is
   * negative. When the pane gets a new size, the reader puts the place that it
   * knows back: it knows the place of this scroll, and not yet the place of a
   * direct scroll of `container` in the same frame.
   */
  scrollBy(pixels: number): void;
  /**
   * The box of `container` as it is now, in pixels of the window, without the
   * part under the reader's own bar. In a view it also ends above a bar of
   * Obsidian and the keyboard. An embed can be partly scrolled out of sight.
   */
  paperInView(): PaperInView;
  /**
   * Offers an outline for the document that is open now. The sidebar shows it
   * when the file has no outline of its own. A close or a reload of the
   * document drops the offer, a later offer replaces it, and null takes it
   * back. With no open document, the call does nothing.
   */
  offerOutline(outline: readonly OfferedOutlineItem[] | null): void;
  /**
   * Adds to what the reader draws. When a callback of an extension throws, or
   * returns a promise that rejects, the reader reports the error and removes
   * everything that the extension added.
   */
  contribute(
    kind: "tools",
    value: ReaderContributions["tools"],
    options?: ContributeOptions,
  ): ToolsContribution;
  contribute<K extends keyof ReaderContributions>(
    kind: K,
    value: ReaderContributions[K],
    options?: ContributeOptions,
  ): Contribution<ReaderContributions[K]>;
  focus(): void;
  on(event: "ready", listener: ReaderEvents["ready"]): () => void;
  on(
    event: "page-rendered",
    listener: ReaderEvents["page-rendered"],
  ): () => void;
  on(event: "waiting", listener: ReaderEvents["waiting"]): () => void;
  on(event: "page-change", listener: ReaderEvents["page-change"]): () => void;
  on(event: "subpath", listener: ReaderEvents["subpath"]): () => void;
}

export interface KeptValues {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export interface ReaderHostContext {
  readonly kind: SurfaceKind;
  readonly file: TFile;
  readonly view: View | null;
  readonly restored: boolean;
  readonly kept: KeptValues;
  unloading(): boolean;
}

export interface ReaderSourceContext {
  readonly kind: SurfaceKind;
  /** `owner` is the source's `owner`, or null when it names none. */
  readonly source: {
    readonly key: string;
    readonly name: string;
    readonly owner: string | null;
  };
  readonly view: View | null;
  readonly restored: boolean;
  unloading(): boolean;
}

export interface ExtensionContext<H> {
  readonly reader: PdfReader;
  readonly host: H;
  readonly subpath: ReaderSubpath | null;
}

export interface ReaderExtension<H = ReaderHostContext> {
  readonly id: string;
  readonly kinds?: readonly SurfaceKind[];
  attach?(context: ExtensionContext<H>): Disposable | void;
  attachSource?(
    context: ExtensionContext<ReaderSourceContext>,
  ): Disposable | void;
}

export {
  answerConnect,
  CONNECT_EVENT,
  connectReader,
  READER_API,
  READY_EVENT,
} from "./connect.ts";
export type { ConnectHandlers } from "./connect.ts";
