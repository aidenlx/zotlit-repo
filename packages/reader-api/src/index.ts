import type { PaneType, TFile, View } from "obsidian";

export const READER_API = { major: 1, minor: 13 } as const;
export const READER_CSS_PARTS = ["root", "scroller", "toolbar"] as const;

export type ReaderCssPart = (typeof READER_CSS_PARTS)[number];

export interface ReaderApi {
  readonly api: { readonly major: number; readonly minor: number };
  readonly readerVersion: string;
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
   * whether a view shows it. Since 1.9.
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
}

export interface RefuseReason {
  readonly supported: readonly number[];
  readonly readerVersion: string;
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
   * `#page=3&quote=…`, the reader marks the quote on that page, and `before`
   * gives the text in front of it when the page has the quote two times
   * (since 1.12). An older reader opens the page with no mark.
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
 * `stalled`: the network stopped sending the bytes of the read (since 1.10).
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
 * included (since 1.10).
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
 * report its `progress`, which the view shows while it waits (since 1.9).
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
   * it. With no `stop`, the Reader closes the tab. Since 1.9.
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
}

export interface PdfPage {
  readonly view: number[];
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
  }): Promise<TextContent>;
  cleanup(): boolean;
}

export interface TextChar {
  readonly c: string;
  readonly u: string;
  readonly rect: number[];
  readonly fontSize: number;
  readonly fontName: string;
  readonly rotation: number;
  readonly baseline: number;
}

export interface TextItem {
  readonly str: string;
  readonly chars?: TextChar[] | undefined;
}

export interface TextMarkedContent {
  readonly type: string;
}

export interface TextContent {
  readonly items: (TextItem | TextMarkedContent)[];
}

export interface DocumentProxy {
  readonly numPages: number;
  getPageLabels(): Promise<string[] | null>;
}

export interface ReaderDocument {
  readonly proxy: DocumentProxy;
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

export type ReaderSlot = "toolbar-start" | "toolbar-end";

export type NavigationTarget =
  | string
  | { readonly pageIndex: number; readonly top?: number }
  | { readonly dest: string };

export type NavigateOutcome =
  | "shown"
  | "no-document"
  | "out-of-range"
  | "unknown-destination"
  | "superseded";

export type PageChangeCause = "restore" | "navigate" | "user";

export interface ReaderEvents {
  ready: (event: {
    readonly document: ReaderDocument;
    readonly first: boolean;
  }) => void;
  "page-rendered": (event: { readonly page: ReaderPage }) => void;
  /** The reader's tab is hidden and the reader has loaded its first page as far as it can, so it draws that page when the tab is shown (since 1.11). */
  waiting: (event: { readonly pageIndex: number }) => void;
  "page-change": (event: {
    readonly pageIndex: number;
    readonly previous: number;
    readonly cause: PageChangeCause;
  }) => void;
  subpath: (event: { readonly subpath: ReaderSubpath }) => void;
}

/** What a selection covers on one page, as an annotation of Zotero stores it. */
export interface SelectedPageText {
  readonly pageIndex: number;
  readonly rects: readonly PdfRect[];
  readonly text: string;
}

export interface SelectedText {
  readonly text: string;
  readonly pages: readonly SelectedPageText[];
}

/** The selection at rest: null while there is none and while a finger moves it. */
export interface ReaderTextSelection extends Observable<SelectedText | null> {
  clear(): void;
  /** Ends the selection at the end of a page, when it goes on after it. */
  endOn(pageIndex: number): void;
  /** Hides the reader's own controls of a selection, until the returned function runs: the caller shows its own. */
  takeControls(): () => void;
}

export interface PdfReader {
  readonly kind: SurfaceKind;
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly state: Observable<ReaderState>;
  readonly document: Observable<ReaderDocument | null>;
  /**
   * The text selection that the reader makes itself, on Obsidian Mobile. Null
   * on desktop, where the selection is the one of the window. Since 1.13.
   */
  readonly textSelection?: ReaderTextSelection | null;
  pageAt(pageIndex: number): ReaderPage | null;
  renderedPages(): readonly ReaderPage[];
  navigate(target: NavigationTarget): Promise<NavigateOutcome>;
  slot(name: ReaderSlot): HTMLElement;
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
  READY_EVENT,
} from "./connect.ts";
export type { ConnectHandlers, ConnectOptions } from "./connect.ts";
