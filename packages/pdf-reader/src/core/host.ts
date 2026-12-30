import type { Observable } from "#/core/types.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";

import type { WordCutter } from "@zotlit/pdf-structure";

export interface MenuItem {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  readonly section?: "copy" | "link" | "action" | "view" | "system";
  readonly checked?: boolean;
  readonly disabled?: boolean;
  run(): void;
}

export interface ReaderLogRecord {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly area: string;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export type PopoverRect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

export interface PopoverArea {
  /** The popover stands in the window of this element, and gives the focus back to it. */
  readonly owner: HTMLElement;
  /** In the viewport of that window. The host reads it each time it places the popover. */
  rect(): PopoverRect;
}

/** Gives the place of the popover in the viewport, from its size in CSS pixels. */
export type PopoverPlace = (popover: {
  readonly anchor: PopoverRect;
  readonly width: number;
  readonly height: number;
}) => { readonly left: number; readonly top: number };

/** `back` is the Back button or gesture of Android, and `outside` a press outside the popover. */
export type PopoverCloseReason = "escape" | "back" | "outside";

interface PopoverContent {
  readonly body: HTMLElement;
  readonly initialFocus?: boolean;
  /** Answer `true` to keep the popover open. */
  readonly onCloseRequest?: (reason: PopoverCloseReason) => boolean;
  /** Runs once, also after `hide()`. */
  readonly onHidden?: () => void;
}

/** With no `place`, the host puts the popover at the edge of its element. */
export type PopoverRequest = PopoverContent &
  (
    | { readonly anchor: HTMLElement; readonly place?: PopoverPlace }
    | { readonly anchor: PopoverArea; readonly place: PopoverPlace }
  );

export interface PopoverHandle {
  /** Call it when the anchor moved, such as after a scroll. */
  reposition(): void;
  hide(): void;
}

/** In CSS pixels from the lower edge of the window. */
export interface LowerEdge {
  /** What the bars of the host, the safe area or the keyboard cover. */
  readonly covered: number;
  /** The keyboard alone. 0 while it is closed. */
  readonly keyboard: number;
}

export interface ReaderHost {
  readonly platform: {
    /** A phone, and not a tablet. */
    readonly phone: boolean;
    readonly touchScreen: boolean;
  };
  readonly lowerEdge: Observable<LowerEdge>;
  /** Until the returned function runs, `onBack` takes each press of the Back button or gesture of Android that nothing above the reader takes. */
  holdBack(onBack: () => void): () => void;
  t(
    key: ReaderStringKey,
    vars?: Readonly<Record<string, string | number>>,
  ): string;
  dateTime(iso: string): string;
  icon(element: HTMLElement, name: string): void;
  menu(at: MouseEvent | HTMLElement, items: readonly MenuItem[]): void;
  popover(request: PopoverRequest): PopoverHandle;
  copy(text: string): Promise<void>;
  link(subpath: string, alias: string): string | null;
  /** The links also open in Obsidian's own PDF view, which knows no passage: they get its `selection` or `annotation` too. */
  readonly linksPosition?: boolean;
  openExternal(url: string): void;
  readonly storage: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  readonly ownTextSelection?: boolean;
  /** Width in CSS pixels, at each side of the window, where the system takes a sideways drag for itself. */
  readonly systemEdge?: number;
  hanCutter?(): WordCutter | undefined;
  lookUp?(text: string): void;
  watchTheme?(onChange: () => void): () => void;
  report(
    error: unknown,
    where: { readonly extension?: string; readonly phase: string },
  ): void;
  log?(record: ReaderLogRecord): void;
}
