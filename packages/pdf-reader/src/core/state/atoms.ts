import type { ReaderDocument } from "#/core/document/document.ts";
import type { Contributed } from "#/core/extensions/contribution.ts";
import type { SearchResults } from "#/core/find/find.ts";
import type { ListChoices } from "#/core/find/list.ts";
import type { SearchDisplay } from "#/core/persist/settings.ts";
import type { Chosen, ChosenState } from "#/core/selection/model.ts";
import type { TextSpan } from "#/core/selection/span.ts";
import type { JustMade } from "#/core/selection/steps.ts";
import type { BarPlace } from "#/core/shell/edge.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { ShellState } from "#/core/shell/state.ts";
import type { OfferedTool, ToolWords } from "#/core/shell/tools.ts";
import type { ContentsAtoms } from "#/core/state/contents.ts";
import type { OutlineSources, ShownOutline } from "#/core/state/outline.ts";
import type { PassageNotice } from "#/core/subpath/passage.ts";
import type { PageTheme } from "#/core/theme/theme.ts";
import type {
  FindState,
  Observable,
  ReaderState,
  SelectedText,
  TextSelectionState,
} from "#/core/types.ts";
import type { PaperProgress } from "#/core/viewer/progress.ts";
import { Equal } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { NO_CHOICES } from "#/core/find/list.ts";
import { scheduleBrowserTask } from "#/core/internal/scheduler.ts";
import { isChosen } from "#/core/selection/model.ts";
import { firstListWidth } from "#/core/shell/dock-place.ts";
import { FIRST_PLACE } from "#/core/shell/edge.ts";
import { hasList, shellAt } from "#/core/shell/state.ts";
import { nextTool } from "#/core/shell/tools.ts";
import { makeContentsAtoms } from "#/core/state/contents.ts";
import { shownOutline, unreadOutline } from "#/core/state/outline.ts";
import { plainPage } from "#/core/theme/theme.ts";

export interface KeptState extends Omit<ReaderState, "sidebar" | "find"> {
  readonly sidebar: Omit<ReaderState["sidebar"], "open">;
  readonly find: Omit<FindState, "open">;
}

const initialKeptState: KeptState = {
  status: "loading",
  failure: null,
  passwordRetry: false,
  pageIndex: 0,
  pageCount: 0,
  pageLabel: null,
  hasPageLabels: false,
  showPageLabels: true,
  zoom: "page-width",
  scale: 1,
  spread: "none",
  sidebar: { panel: "thumbnails", width: firstListWidth(false), place: "auto" },
  find: {
    query: "",
    caseSensitive: false,
    highlightAll: true,
    matchDiacritics: false,
    entireWord: false,
    phase: "idle",
    result: null,
  },
  themed: false,
};

export const initialReaderState: ReaderState = {
  ...initialKeptState,
  sidebar: { ...initialKeptState.sidebar, open: false },
  find: { ...initialKeptState.find, open: false },
};

export const nothingContributed: Contributed = {
  tools: [],
  commands: [],
  "view-actions": [],
  "display-settings": [],
  selection: [],
  card: [],
  message: [],
  "sidebar-tab": [],
  need: [],
  search: [],
};

export interface ListRoom {
  readonly fitsBeside: boolean;
  readonly headerInSight: boolean;
}

export interface ReaderAtoms extends Disposable {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly stateAtom: Atom.Atom<ReaderState>;
  readonly shellAtom: Atom.Writable<ShellState>;
  readonly documentAtom: Atom.Atom<ReaderDocument | null>;
  readonly outlineAtom: Atom.Atom<ShownOutline>;
  readonly chosenAtom: Atom.Writable<ChosenState>;
  readonly justMadeAtom: Atom.Writable<JustMade | null>;
  readonly widerSentenceAtom: Atom.Writable<TextSpan | null>;
  readonly allColorsForAtom: Atom.Writable<Chosen | null>;
  readonly copiedAtom: Atom.Writable<SelectedText | null>;
  readonly labelsAtom: Atom.Writable<readonly string[] | null>;
  readonly listRoomAtom: Atom.Writable<ListRoom>;
  readonly focusListOnDrawAtom: Atom.Writable<boolean>;
  readonly contents: ContentsAtoms;
  readonly pageThemeAtom: Atom.Writable<PageTheme>;
  readonly passageAtom: Atom.Writable<PassageNotice | null>;
  readonly progressAtom: Atom.Writable<PaperProgress | null>;
  readonly contributedAtom: Atom.Writable<Contributed>;
  readonly resultsAtom: Atom.Writable<SearchResults | null>;
  readonly choicesAtom: Atom.Writable<ListChoices>;
  readonly searchDisplayAtom: Atom.Writable<SearchDisplay>;
  readonly recentAtom: Atom.Writable<readonly string[]>;
  readonly searchFocusAskedAtom: Atom.Writable<boolean>;
  readonly handAtom: Atom.Writable<ToolInHand | null>;
  readonly lastToolAtom: Atom.Writable<ToolInHand | null>;
  readonly nextToolAtom: Atom.Atom<OfferedTool | null>;
  readonly toolWordsAtom: Atom.Writable<ToolWords | null>;
  readonly barPlaceAtom: Atom.Writable<BarPlace>;
  readonly barPullAtom: Atom.Writable<BarPlace | null>;
  write<A>(atom: Atom.Writable<A>, value: A): void;
  readonly state: Observable<ReaderState>;
  readonly document: Observable<ReaderDocument | null>;
  readonly selected: Observable<TextSelectionState>;
  readonly contributed: Observable<Contributed>;
  update(change: (state: KeptState) => KeptState): void;
  setDocument(document: ReaderDocument | null): void;
  setOutline(change: Partial<OutlineSources>): void;
}

function observe<A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  options: {
    readonly live: () => boolean;
    readonly report: (error: unknown) => void;
  },
): Observable<A> & { close(): void } {
  const { live, report } = options;
  let last = registry.get(atom);
  const listeners = new Set<(value: A, previous: A) => void>();
  const stop = registry.subscribe(atom, (value) => {
    const previous = last;
    last = value;
    if (!live()) return;
    for (const listener of listeners) {
      try {
        listener(value, previous);
      } catch (error) {
        report(error);
      }
    }
  });
  return {
    get: () => (live() ? registry.get(atom) : last),
    subscribe: (listener) => {
      if (!live()) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      listeners.clear();
      stop();
    },
  };
}

export function makeReaderAtoms(
  report: (error: unknown, phase: string) => void,
): ReaderAtoms {
  const registry = AtomRegistry.make({ scheduleTask: scheduleBrowserTask });
  const keptAtom = Atom.make(initialKeptState);
  const shellAtom = Atom.make(shellAt("roomy"));
  const findAtom = Atom.make((get): FindState => ({
    ...get(keptAtom).find,
    open: get(shellAtom).panel === "search",
  })).pipe(Atom.withEquality(Equal.equals));
  const sidebarAtom = Atom.make((get): ReaderState["sidebar"] => ({
    ...get(keptAtom).sidebar,
    open: hasList(get(shellAtom)),
  })).pipe(Atom.withEquality(Equal.equals));
  const stateAtom = Atom.make((get): ReaderState => ({
    ...get(keptAtom),
    find: get(findAtom),
    sidebar: get(sidebarAtom),
  }));
  const documentAtom = Atom.make<ReaderDocument | null>(null);
  const outlineSourcesAtom = Atom.make<OutlineSources>(unreadOutline);
  const outlineAtom = Atom.make((get) => shownOutline(get(outlineSourcesAtom)));
  const chosenAtom = Atom.make<ChosenState>(null);
  const selectedAtom = Atom.make((get): TextSelectionState => {
    const chosen = get(chosenAtom);
    return isChosen(chosen) ? chosen.selected : chosen;
  });
  const justMadeAtom = Atom.make<JustMade | null>(null);
  const widerSentenceAtom = Atom.make<TextSpan | null>(null);
  const allColorsForAtom = Atom.make<Chosen | null>(null);
  const copiedAtom = Atom.make<SelectedText | null>(null);
  const labelsAtom = Atom.make<readonly string[] | null>(null);
  const listRoomAtom = Atom.make<ListRoom>({
    fitsBeside: false,
    headerInSight: true,
  });
  const focusListOnDrawAtom = Atom.make(false);
  const contents = makeContentsAtoms(outlineAtom);
  const pageThemeAtom = Atom.make<PageTheme>(plainPage);
  const passageAtom = Atom.make<PassageNotice | null>(null);
  const progressAtom = Atom.make<PaperProgress | null>(null);
  const contributedAtom = Atom.make(nothingContributed);
  const resultsAtom = Atom.make<SearchResults | null>(null);
  const choicesAtom = Atom.make(NO_CHOICES);
  const searchDisplayAtom = Atom.make<SearchDisplay>({
    allFolded: false,
    sentence: false,
  });
  const recentAtom = Atom.make<readonly string[]>([]);
  const searchFocusAskedAtom = Atom.make(false);
  const handAtom = Atom.make<ToolInHand | null>(null);
  const lastToolAtom = Atom.make<ToolInHand | null>(null);
  const nextToolAtom = Atom.make((get) =>
    nextTool(get(contributedAtom), get(lastToolAtom)),
  );
  const toolWordsAtom = Atom.make<ToolWords | null>(null);
  const barPlaceAtom = Atom.make(FIRST_PLACE);
  const barPullAtom = Atom.make<BarPlace | null>(null);
  const held = [
    registry.mount(keptAtom),
    registry.mount(shellAtom),
    registry.mount(stateAtom),
    registry.mount(documentAtom),
    registry.mount(chosenAtom),
    registry.mount(selectedAtom),
    registry.mount(justMadeAtom),
    registry.mount(widerSentenceAtom),
    registry.mount(allColorsForAtom),
    registry.mount(copiedAtom),
    registry.mount(outlineAtom),
    registry.mount(labelsAtom),
    registry.mount(listRoomAtom),
    registry.mount(focusListOnDrawAtom),
    registry.mount(contents.shown),
    registry.mount(contents.query),
    registry.mount(contents.seen),
    registry.mount(pageThemeAtom),
    registry.mount(passageAtom),
    registry.mount(progressAtom),
    registry.mount(contributedAtom),
    registry.mount(resultsAtom),
    registry.mount(choicesAtom),
    registry.mount(searchDisplayAtom),
    registry.mount(recentAtom),
    registry.mount(searchFocusAskedAtom),
    registry.mount(handAtom),
    registry.mount(lastToolAtom),
    registry.mount(nextToolAtom),
    registry.mount(toolWordsAtom),
    registry.mount(barPlaceAtom),
    registry.mount(barPullAtom),
  ];
  let live = true;
  const isLive = () => live;
  const state = observe(registry, stateAtom, {
    live: isLive,
    report: (error) => report(error, "subscribe:state"),
  });
  const document = observe(registry, documentAtom, {
    live: isLive,
    report: (error) => report(error, "subscribe:document"),
  });
  const selected = observe(registry, selectedAtom, {
    live: isLive,
    report: (error) => report(error, "subscribe:text-selection"),
  });
  const contributed = observe(registry, contributedAtom, {
    live: isLive,
    report: (error) => report(error, "subscribe:contributed"),
  });
  return {
    registry,
    stateAtom,
    shellAtom,
    documentAtom,
    outlineAtom,
    chosenAtom,
    justMadeAtom,
    widerSentenceAtom,
    allColorsForAtom,
    copiedAtom,
    labelsAtom,
    listRoomAtom,
    focusListOnDrawAtom,
    contents,
    pageThemeAtom,
    passageAtom,
    progressAtom,
    contributedAtom,
    resultsAtom,
    choicesAtom,
    searchDisplayAtom,
    recentAtom,
    searchFocusAskedAtom,
    handAtom,
    lastToolAtom,
    nextToolAtom,
    toolWordsAtom,
    barPlaceAtom,
    barPullAtom,
    write: (atom, value) => {
      if (live && registry.get(atom) !== value) registry.set(atom, value);
    },
    state,
    document,
    selected,
    contributed,
    update: (change) => {
      if (!live) return;
      const current = registry.get(keptAtom);
      const next = change(current);
      if (next !== current) registry.set(keptAtom, next);
    },
    setDocument: (value) => {
      if (live && registry.get(documentAtom) !== value) {
        registry.set(documentAtom, value);
      }
    },
    setOutline: (change) => {
      if (!live) return;
      const current = registry.get(outlineSourcesAtom);
      registry.set(outlineSourcesAtom, { ...current, ...change });
    },
    [Symbol.dispose]: () => {
      if (!live) return;
      live = false;
      state.close();
      document.close();
      selected.close();
      contributed.close();
      for (const release of held) release();
      registry.dispose();
    },
  };
}
