import type { ReaderDocument } from "#/core/document/document.ts";
import type { PdfEngine, WatchedSource } from "#/core/engine/engine.ts";
import type {
  ContributeOptions,
  Contributed,
  Contribution,
  ContributionKind,
  ReaderContributions,
  ToolsContribution,
} from "#/core/extensions/contribution.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type { ListPlace } from "#/core/shell/dock-place.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { ListPanel } from "#/core/shell/list-tabs.ts";
import type { DisplayRow } from "#/core/state/display.ts";
import type { Subpath } from "#/core/subpath/parse.ts";
import type { PlaceLink } from "#/core/subpath/quoted.ts";
import type { PageViewport } from "#/pdfjs.ts";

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

export interface MountOptions<H = unknown> {
  readonly engine: PdfEngine;
  readonly source: WatchedSource;
  readonly host: ReaderHost;
  readonly hostContext: H;
  readonly kind: SurfaceKind;
  readonly subpath?: string | null;
  readonly place?: ReaderPlace | null;
  readonly extensions?: readonly ReaderExtension<H>[];
  readonly deferUntilVisible?: boolean;
  /** An empty element in the header of the view, for the button that opens the list. */
  readonly listButtonPlace?: HTMLElement;
}

export type NavigationTarget =
  | string
  | { readonly place: ReaderPlace }
  | {
      readonly pageIndex: number;
      readonly top?: number;
      readonly left?: number;
      readonly continuation?: boolean;
    }
  | { readonly dest: string };

export type NavigateOutcome =
  | "shown"
  | "no-document"
  | "out-of-range"
  | "unknown-destination"
  | "superseded";

export interface OfferedOutlineItem {
  readonly title: string;
  readonly pageIndex: number;
  readonly top: number | null;
  readonly items: readonly OfferedOutlineItem[];
}

export interface ReaderPlace {
  readonly pageIndex: number;
  readonly left: number;
  readonly top: number;
  readonly zoom: ReaderZoom;
}

export interface ReaderPosition {
  readonly pageIndex: number;
  readonly subpath: string;
  readonly place: ReaderPlace | null;
}

export type ReaderZoom =
  | number
  | "column"
  | "page-width"
  | "page-height"
  | "page-fit"
  | "auto";

export interface FindState {
  readonly open: boolean;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly highlightAll: boolean;
  readonly matchDiacritics: boolean;
  readonly entireWord: boolean;
  readonly phase: "idle" | "pending" | "found" | "not-found";
  readonly result: {
    /** 0 until a hit is chosen. */
    readonly current: number;
    readonly total: number;
    readonly capped: boolean;
  } | null;
}

export type FailureReason =
  | "unreadable"
  | "changed"
  | "invalid"
  | "too-large"
  | "in-icloud"
  | "password-cancelled"
  | "engine-disposed"
  | "pdfjs-data";

export interface ReaderState {
  readonly status: "loading" | "password" | "ready" | "failed";
  readonly failure: {
    readonly reason: FailureReason;
    readonly message: string;
  } | null;
  readonly passwordRetry: boolean;
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly pageLabel: string | null;
  readonly hasPageLabels: boolean;
  readonly showPageLabels: boolean;
  readonly zoom: ReaderZoom;
  readonly scale: number;
  readonly spread: "none" | "odd" | "even";
  readonly sidebar: {
    readonly open: boolean;
    readonly panel: ListPanel;
    readonly width: number;
    readonly place: ListPlace;
  };
  readonly find: FindState;
  readonly themed: boolean;
}

export interface ReaderIntent {
  readonly zoom?: ReaderZoom;
  readonly spread?: ReaderState["spread"];
  readonly themed?: boolean;
  readonly showPageLabels?: boolean;
  readonly sidebar?: Partial<ReaderState["sidebar"]>;
  readonly find?: Partial<Omit<FindState, "phase" | "result">>;
}

export type ReaderCommand =
  | "next-column"
  | "previous-column"
  | `take-tool-${1 | 2 | 3 | 4 | 5 | 6}`
  | "zoom-in"
  | "zoom-out"
  | "next-page"
  | "previous-page"
  | "find"
  | "find-next"
  | "find-previous"
  | "escape";

export type PageChangeCause = "restore" | "navigate" | "user";

export interface ReaderEvents {
  document: (event: { readonly document: ReaderDocument | null }) => void;
  ready: (event: {
    readonly document: ReaderDocument;
    readonly first: boolean;
  }) => void;
  "page-rendered": (event: { readonly page: ReaderPage }) => void;
  waiting: (event: { readonly pageIndex: number }) => void;
  "page-change": (event: {
    readonly pageIndex: number;
    readonly previous: number;
    readonly cause: PageChangeCause;
  }) => void;
  subpath: (event: { readonly subpath: Subpath }) => void;
  "window-migrated": (event: { readonly window: Window }) => void;
}

export interface PutDownRequest {
  readonly extension: string | null;
  readonly toolIds: readonly string[];
}

export interface SelectedPageText {
  readonly pageIndex: number;
  readonly rects: readonly PdfRect[];
  readonly text: string;
}

export interface SelectedText {
  readonly text: string;
  readonly pages: readonly SelectedPageText[];
}

export type TextSelectionState = SelectedText | "adjusting" | null;

export interface ReaderTextSelection extends Observable<TextSelectionState> {
  clear(): void;
  endOn(pageIndex: number): void;
  hideBar(): () => void;
}

export interface PdfReader extends Disposable {
  readonly kind: SurfaceKind;
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly state: Observable<ReaderState>;
  readonly document: Observable<ReaderDocument | null>;
  readonly textSelection: ReaderTextSelection | null;
  readonly contributed: Observable<Contributed>;
  whenReady(): Promise<ReaderDocument | null>;
  settled(): Promise<void>;
  pageAt(pageIndex: number): ReaderPage | null;
  renderedPages(): readonly ReaderPage[];
  whenRendered(pageIndex: number): Promise<ReaderPage | null>;
  navigate(
    target: NavigationTarget,
    by?: "link" | "history",
  ): Promise<NavigateOutcome>;
  scrollBy(pixels: number): void;
  paperInView(): Sides;
  offerOutline(outline: readonly OfferedOutlineItem[] | null): void;
  contribute(
    kind: "tools",
    value: ReaderContributions["tools"],
    options?: ContributeOptions,
  ): ToolsContribution;
  contribute<K extends ContributionKind>(
    kind: K,
    value: ReaderContributions[K],
    options?: ContributeOptions,
  ): Contribution<ReaderContributions[K]>;
  set(intent: ReaderIntent): void;
  command(command: ReaderCommand): boolean;
  displayRows(): readonly DisplayRow[];
  redraw(pageIndex?: number): Promise<void>;
  position(): ReaderPosition | null;
  focus(): void;
  windowMigrated(): void;
  on<K extends keyof ReaderEvents>(
    event: K,
    listener: ReaderEvents[K],
  ): () => void;
}

export interface ExtensionContext<H> {
  readonly reader: PdfReader;
  readonly host: H;
  readonly subpath: Subpath | null;
}

export type ContextTarget =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly pageIndex: number;
      readonly link: PlaceLink;
    }
  | {
      readonly kind: "page";
      readonly pageIndex: number;
      readonly point: readonly [number, number];
    }
  | {
      readonly kind: "pdf-annotation";
      readonly pageIndex: number;
      readonly id: string;
      readonly link: PlaceLink;
    }
  | { readonly kind: "thumbnail"; readonly pageIndex: number }
  | {
      readonly kind: "outline";
      readonly title: string;
      readonly subpath: string;
    };

export interface ReaderExtension<H = unknown> {
  readonly id: string;
  readonly kinds?: readonly SurfaceKind[];
  drawPage?(page: ReaderPage, layer: HTMLElement, reader: PdfReader): void;
  attach?(context: ExtensionContext<H>): Disposable | void;
  contextMenu?(target: ContextTarget, reader: PdfReader): readonly MenuItem[];
}
