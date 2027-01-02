import type { Observable } from "#/core/types.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";

import type { WordCutter } from "@zotlit/pdf-structure";
import type { Detent, SheetDetents } from "@zotlit/ui/sheet-drag.ts";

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
  /** A press on an element that it answers `true` for is no press outside. */
  readonly holds?: (element: Element) => boolean;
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
  /** What a bar of the host or the keyboard covers. */
  readonly covered: number;
  /** The keyboard alone. 0 while it is closed. */
  readonly keyboard: number;
}

/** `outside` is a press on the dimmed part, `drag` a pull down to the lower edge, and `sidebar` a sidebar of the host that opens and would lie under the sheet, or the sidebar of the sheet that closes. */
export type SheetCloseReason =
  | "escape"
  | "back"
  | "outside"
  | "drag"
  | "sidebar";

export interface SheetRequest {
  /** The sheet stands in the window of this element, and gives the focus back to it. It stays there when the reader moves to another window: hide it and ask for it again. */
  readonly owner: HTMLElement;
  /** Stands under the grabber. A drag of it moves the sheet, and its buttons stay buttons. */
  readonly header?: HTMLElement;
  /** Scrolls under the header, and ends above the safe area and the keyboard: the host keeps that room free. Take no room for `ReaderHost.lowerEdge` in it, which still counts the bar that the host hides while the sheet is open. */
  readonly body: HTMLElement;
  /** The accessible name. */
  readonly label: string;
  /** With no `closed`, a pull down leaves the sheet open. */
  readonly detents: SheetDetents;
  readonly opensAt: Exclude<Detent, "closed">;
  /** Dims what is behind the sheet, and takes the presses there. */
  readonly modal?: boolean;
  /** Answer `true` to keep the sheet open. */
  readonly onCloseRequest?: (reason: SheetCloseReason) => boolean;
  /** Runs once, when the sheet has left the screen, also after `hide()`. */
  readonly onHidden?: () => void;
}

export interface SheetHandle {
  setLabel(label: string): void;
  hide(): void;
}

/** In the order of the text, matched as each other search of the host does. */
export type FindWords = (
  text: string,
  words: string,
) => readonly (readonly [start: number, end: number])[];

export interface ReaderHost {
  readonly history?:
    | {
        capture(): () => void;
        back(): void;
        arrowVisible(): boolean;
      }
    | undefined;
  readonly platform: {
    /** A phone, and not a tablet. */
    readonly phone: boolean;
    readonly touchScreen: boolean;
  };
  readonly lowerEdge: Observable<LowerEdge>;
  paneRect?(): PopoverRect | undefined;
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
  /** Only for a phone: on a computer Obsidian gives the sheet no height, also in a narrow pane. */
  sheet(request: SheetRequest): SheetHandle;
  findWords(): Promise<FindWords>;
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
