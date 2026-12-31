import type {
  Observable,
  PdfRect,
  SelectedText,
  SurfaceKind,
} from "#/core/types.ts";

export type ReaderForm = "narrow" | "wide";

export interface ContentFrame {
  readonly form: Observable<ReaderForm>;
  readonly shown: Observable<boolean>;
}

export interface MountedContent {
  unmount(): void;
  readonly save: (() => void | Promise<void>) | null;
}

export interface ContentNode {
  mount(container: HTMLElement, frame: ContentFrame): MountedContent;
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
  readonly options: ContentNode | null;
  held(on: boolean): void | Promise<void>;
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

export interface SelectionAction {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly blocked: string | null;
  readonly key: string | null;
  run(words: SelectedText): void | Promise<void>;
}

export interface MadeMark {
  recolor(color: ReaderColor): void | Promise<void>;
  comment(): void | Promise<void>;
}

export interface ReadyMarks {
  readonly kind: "ready";
  readonly colors: readonly ReaderColor[];
  readonly recent: readonly ReaderColor[];
  readonly color: ReaderColor;
  mark(words: SelectedText, color: ReaderColor): Promise<MadeMark | null>;
  comment(words: SelectedText): void | Promise<void>;
}

export interface BlockedMarks {
  readonly kind: "blocked";
  readonly reason: string;
  readonly action: MessageAction | null;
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
  readonly body: ContentNode;
  closed(): void | Promise<void>;
}

export interface ReaderMessage {
  readonly text: string;
  readonly action: MessageAction | null;
  readonly target: readonly PageRects[];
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
  readonly message: ReaderMessage;
  readonly "sidebar-tab": SidebarTab;
  readonly need: NeedLine;
  readonly search: SearchProvider;
}

export interface ContributeOptions {
  readonly kinds?: readonly SurfaceKind[];
  readonly order?: number;
}

export interface Contribution<T> extends Disposable {
  replace(value: T): void;
}

export interface ToolsContribution extends Contribution<readonly ReaderTool[]> {
  putDown(): void;
}

export type ContributionKind = keyof ReaderContributions;

export interface DrawnMount {
  saveAndUnmount(): Promise<void>;
}

export interface DrawnContent {
  mount(place: HTMLElement, frame: ContentFrame): DrawnMount;
}

export type Drawn<T> = T extends ContentNode
  ? DrawnContent
  : T extends (...args: infer A) => void | Promise<void>
    ? (...args: A) => void
    : T extends (...args: infer A) => Promise<infer R>
      ? (...args: A) => Promise<Drawn<R> | null>
      : T extends object
        ? { readonly [K in keyof T]: Drawn<T[K]> }
        : T;

/** A callback in it never throws, and does nothing once its contribution is gone. */
export type DrawnContributions = {
  readonly [K in ContributionKind]: Drawn<ReaderContributions[K]>;
};

/** `extension` is null for what the reader itself contributed. */
export interface Offer<K extends ContributionKind> {
  readonly contributionId: number;
  readonly extension: string | null;
  readonly order: number;
  readonly value: DrawnContributions[K];
}

export type Contributed = {
  readonly [K in ContributionKind]: readonly Offer<K>[];
};
