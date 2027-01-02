import type { ReaderDocument } from "#/core/document/document.ts";
import type { Contributed, PageRects } from "#/core/extensions/contribution.ts";
import type { SearchResults } from "#/core/find/find.ts";
import type { ListChoices } from "#/core/find/list.ts";
import type { Piece } from "#/core/find/page-text.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type { SearchDisplay } from "#/core/persist/settings.ts";
import type { Chosen, ChosenState } from "#/core/selection/model.ts";
import type { TextSpan } from "#/core/selection/span.ts";
import type { JustMade, WordSteps } from "#/core/selection/steps.ts";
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
  ReaderPage,
  ReaderState,
  SelectedText,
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
  readonly aspectRatio: number;
  toBox(rect: PdfRect): PageBox;
}

export interface SearchActions {
  openSearch(): void;
  searchFor(words: string): void;
  chooseHit(index: number, key: boolean): void;
  stepHit(by: 1 | -1): void;
  goToRow(target: PageRects, key: boolean): void;
  excerpt(index: number): {
    readonly pageIndex: number;
    readonly pieces: readonly Piece[];
  };
  setSearchDisplay(display: SearchDisplay): void;
  clearRecent(): void;
}

export interface ChromeActions extends SearchActions {
  hasColumns(): Promise<boolean>;
  set(intent: ReaderIntent): void;
  command(command: ReaderCommand): void;
  goToPage(
    pageIndex: number,
    origin: "thumbnail" | "page",
    key?: boolean,
  ): void;
  stepPage(direction: "next" | "previous"): void;
  slideTo(progress: number): void;
  turnWheel(event: WheelEvent): void;
  bindProgressVariable(element: HTMLElement): () => void;
  paperInView(): Sides;
  clientLinesOf(words: SelectedText): readonly Sides[];
  onPaperMove(moved: () => void): () => void;
  keepOverBar(
    bar: Element,
    words: () => {
      readonly lines: readonly Sides[];
      readonly handleReach: number;
    },
  ): () => void;
  watchPage(pageIndex: number, draw: (page: ReaderPage) => void): () => void;
  focusPaper(): void;
  /** The ratio of the first page until the size of this one is known. */
  pageRatio(pageIndex: number): number;
  goToDestination(dest: string | readonly unknown[], key: boolean): void;
  openUrl(url: string): void;
  runAction(action: string): void;
  placeSections(): void;
  showSectionMenu(
    node: OutlineNode | null,
    at: MouseEvent | HTMLElement,
    first: readonly MenuItem[],
  ): Promise<void>;
  renderThumbnail(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: { readonly signal: AbortSignal; readonly theme: PageTheme },
  ): Promise<ThumbnailPage | null>;
  onEscape(used: () => boolean): () => void;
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
  readonly focusListOnDraw: Atom.Writable<boolean>;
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
  readonly chosen: Atom.Atom<ChosenState>;
  readonly justMade: Atom.Atom<JustMade | null>;
  readonly widerSentence: Atom.Atom<TextSpan | null>;
  readonly allColorsFor: Atom.Writable<Chosen | null>;
  readonly copied: Atom.Atom<SelectedText | null>;
  readonly steps: WordSteps;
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
