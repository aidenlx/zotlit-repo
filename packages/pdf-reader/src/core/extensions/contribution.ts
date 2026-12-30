import type { PdfRect, SelectedText, SurfaceKind } from "#/core/types.ts";

export interface ContentNode {
  mount(container: HTMLElement): () => void;
}

export interface ReaderAction {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly blocked: string | null;
  run(from: HTMLElement): void | Promise<void>;
}

export interface ReaderTool {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly blocked: string | null;
  readonly color: string | null;
  readonly pressed: boolean;
  readonly options: ContentNode | null;
  press(on: boolean): void | Promise<void>;
}

export interface DisplaySetting {
  readonly id: string;
  readonly name: string;
  readonly value: boolean;
  set(value: boolean): void | Promise<void>;
}

export interface ReaderColor {
  readonly value: string;
  readonly name: string;
}

export interface MessageAction {
  readonly name: string;
  run(): void | Promise<void>;
}

export interface ReaderMessage {
  readonly text: string;
  readonly action: MessageAction | null;
}

export interface SelectionAction {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly blocked: string | null;
  readonly key: string | null;
  run(words: SelectedText): void | Promise<void>;
}

export interface ReadyMarks {
  readonly kind: "ready";
  readonly colors: readonly ReaderColor[];
  readonly recent: readonly ReaderColor[];
  readonly color: ReaderColor;
  readonly made: {
    readonly color: ReaderColor;
    recolor(color: ReaderColor): void | Promise<void>;
  } | null;
  mark(words: SelectedText, color: ReaderColor): void | Promise<void>;
  comment(words: SelectedText): void | Promise<void>;
}

export interface BlockedMarks {
  readonly kind: "blocked";
  readonly reason: ReaderMessage;
}

export interface SelectionActions {
  readonly marks: ReadyMarks | BlockedMarks;
  readonly actions: readonly SelectionAction[];
}

export interface PageRects {
  readonly pageIndex: number;
  readonly rects: readonly PdfRect[];
}

export interface ReaderCard {
  readonly name: string;
  readonly target: readonly PageRects[];
  readonly body: ContentNode | ReaderMessage;
  closed(): void | Promise<void>;
}

export interface ThumbnailMark extends PageRects {
  readonly color: string;
}

export interface SidebarTab {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly key: string | null;
  readonly content: ContentNode;
  readonly thumbnailMarks: readonly ThumbnailMark[];
}

export interface NeedLine {
  readonly needs: readonly string[];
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
  readonly label: string;
  readonly text: string;
  readonly matches: readonly (readonly [start: number, end: number])[];
  readonly color: ReaderColor | null;
  readonly target: PageRects;
}

export interface SearchProvider {
  readonly id: string;
  readonly name: string;
  search(
    query: SearchQuery,
    signal: AbortSignal,
  ): Promise<readonly SearchRow[]>;
}

export interface ReaderContributions {
  readonly tools: readonly ReaderTool[];
  readonly commands: readonly ReaderAction[];
  readonly "view-actions": readonly ReaderAction[];
  readonly "display-settings": readonly DisplaySetting[];
  readonly selection: SelectionActions;
  readonly card: ReaderCard;
  readonly "sidebar-tab": SidebarTab;
  readonly need: NeedLine;
  readonly search: SearchProvider;
}

export interface ContributeOptions {
  readonly kinds?: readonly SurfaceKind[];
}

export interface Contribution<T> extends Disposable {
  replace(value: T): void;
}

export type ContributionKind = keyof ReaderContributions;

export interface DrawnSearch extends Omit<SearchProvider, "search"> {
  /** Null when the answer came too late: the query, the document or the provider changed. */
  search(
    query: SearchQuery,
    signal: AbortSignal,
  ): Promise<readonly SearchRow[] | null>;
}

/** The callbacks answer nothing: the reader takes the errors and the promises. */
export type Drawn<T> = T extends ContentNode
  ? ContentNode
  : T extends (...args: infer A) => void | Promise<void>
    ? (...args: A) => void
    : T extends object
      ? { readonly [K in keyof T]: Drawn<T[K]> }
      : T;

/**
 * What a view of the reader draws. A callback in it never throws, and does
 * nothing once its contribution is gone. A `ContentNode` in it makes the
 * container of the extension inside the element that the view gives.
 */
export type DrawnContributions = {
  readonly [K in ContributionKind]: K extends "search"
    ? DrawnSearch
    : Drawn<ReaderContributions[K]>;
};

/** `extension` is null for what the reader itself contributed. */
export interface Offer<K extends ContributionKind> {
  readonly extension: string | null;
  readonly value: DrawnContributions[K];
}

/** In the order in which they came. */
export type Contributed = {
  readonly [K in ContributionKind]: readonly Offer<K>[];
};
