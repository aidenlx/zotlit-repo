import type { ReaderDocument } from "#/core/document/document.ts";
import type { Contributed, PageRects } from "#/core/extensions/contribution.ts";
import type { SearchResults } from "#/core/find/find.ts";
import type { ListChoices } from "#/core/find/list.ts";
import type { Piece } from "#/core/find/page-text.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type { SearchDisplay } from "#/core/persist/settings.ts";
import type { BarPlace } from "#/core/shell/edge.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { ShellState } from "#/core/shell/state.ts";
import type { OfferedTool, Tools, ToolWords } from "#/core/shell/tools.ts";
import type { ListRoom } from "#/core/state/atoms.ts";
import type { ContentsAtoms } from "#/core/state/contents.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import type { PassageNotice } from "#/core/subpath/passage.ts";
import type { PageTheme } from "#/core/theme/theme.ts";
import type {
  ContextTarget,
  PageBox,
  PdfRect,
  ReaderCommand,
  ReaderIntent,
  ReaderState,
  SurfaceKind,
} from "#/core/types.ts";
import type { PaperProgress } from "#/core/viewer/progress.ts";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Redacted from "effect/Redacted";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

export interface OutlineNode {
  readonly title: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly dest: string | readonly unknown[] | null;
  readonly url: string | null;
  readonly action: string | null;
  readonly items: readonly OutlineNode[];
}

export interface ThumbnailPage {
  /** The width of the page by its height. */
  readonly ratio: number;
  toBox(rect: PdfRect): PageBox;
}

export interface SearchActions {
  openSearch(): void;
  searchFor(words: string): void;
  chooseHit(index: number): void;
  stepHit(by: 1 | -1): void;
  goToRow(target: PageRects): void;
  excerpt(index: number): {
    readonly pageIndex: number;
    readonly pieces: readonly Piece[];
  };
  setSearchDisplay(display: SearchDisplay): void;
  clearRecent(): void;
}

export interface ChromeActions extends SearchActions {
  set(intent: ReaderIntent): void;
  command(command: ReaderCommand): void;
  goToPage(pageIndex: number): void;
  stepPage(direction: "next" | "previous"): void;
  slideTo(progress: number): void;
  turnWheel(event: WheelEvent): void;
  bindProgressVariable(element: HTMLElement): () => void;
  paperInView(): Sides;
  focusPaper(): void;
  goToDestination(dest: string | readonly unknown[]): void;
  openUrl(url: string): void;
  runAction(action: string): void;
  /** Asks the document once for each outline. */
  placeSections(): void;
  /** The items, and then what the reader and its extensions have for the entry. */
  showSectionMenu(
    node: OutlineNode | null,
    at: MouseEvent | HTMLElement,
    items: readonly MenuItem[],
  ): Promise<void>;
  renderThumbnail(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: { readonly signal: AbortSignal; readonly theme: PageTheme },
  ): Promise<ThumbnailPage | null>;
  /** While the list is open, asked before the shell for each Escape. `true`: it used the key. */
  onEscape(used: () => boolean): () => void;
  focusPaper(): void;
  submitPassword(password: Redacted.Redacted<string>): void;
  cancelPassword(): void;
  loadAnyway(): void;
  stepPassage(by: 1 | -1): void;
  send(event: ShellEvent): void;
  openAgain(): void;
  showMenu(target: ContextTarget, at: MouseEvent | HTMLElement): void;
}

export interface ChromeModel {
  readonly host: ReaderHost;
  readonly kind: SurfaceKind;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly state: Atom.Atom<ReaderState>;
  readonly shell: Atom.Atom<ShellState>;
  readonly contributed: Atom.Atom<Contributed>;
  readonly document: Atom.Atom<ReaderDocument | null>;
  readonly outline: Atom.Atom<ShownOutline>;
  readonly labels: Atom.Atom<readonly string[] | null>;
  readonly listRoom: Atom.Atom<ListRoom>;
  readonly listFocus: Atom.Writable<boolean>;
  readonly contents: ContentsAtoms;
  readonly listButtonPlace: HTMLElement | undefined;
  readonly pageTheme: Atom.Atom<PageTheme>;
  readonly passage: Atom.Atom<PassageNotice | null>;
  readonly progress: Atom.Atom<PaperProgress | null>;
  readonly results: Atom.Atom<SearchResults | null>;
  readonly choices: Atom.Writable<ListChoices>;
  readonly searchDisplay: Atom.Atom<SearchDisplay>;
  readonly recent: Atom.Atom<readonly string[]>;
  readonly searchFocusAsked: Atom.Writable<boolean>;
  readonly hand: Atom.Atom<ToolInHand | null>;
  readonly nextTool: Atom.Atom<OfferedTool | null>;
  readonly toolWords: Atom.Atom<ToolWords | null>;
  readonly barPlace: Atom.Atom<BarPlace>;
  readonly barPull: Atom.Atom<BarPlace | null>;
  readonly tools: Tools;
  readonly actions: ChromeActions;
}

export function pageText(
  labels: readonly string[] | null,
  showPageLabels: boolean,
  pageIndex: number,
): string {
  return (
    (showPageLabels ? labels?.[pageIndex] : undefined) ?? String(pageIndex + 1)
  );
}

export const ChromeContext = createContext<ChromeModel | null>(null);

export function useChrome(): ChromeModel {
  const model = useContext(ChromeContext);
  if (!model) throw new Error("The reader chrome has no model");
  return model;
}
