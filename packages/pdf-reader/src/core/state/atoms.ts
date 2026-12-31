import type { ReaderDocument } from "#/core/document/document.ts";
import type { Contributed } from "#/core/extensions/contribution.ts";
import type { OutlineSources, ShownOutline } from "#/core/state/outline.ts";
import type { PassageNotice } from "#/core/subpath/passage.ts";
import type { PageTheme } from "#/core/theme/theme.ts";
import type {
  Observable,
  ReaderState,
  TextSelectionState,
} from "#/core/types.ts";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scheduleBrowserTask } from "#/core/internal/scheduler.ts";
import { MIN_SIDEBAR_WIDTH } from "#/core/persist/settings.ts";
import { shownOutline, unreadOutline } from "#/core/state/outline.ts";
import { plainPage } from "#/core/theme/theme.ts";

export const initialReaderState: ReaderState = {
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
  sidebar: { open: false, panel: "thumbnails", width: MIN_SIDEBAR_WIDTH },
  find: {
    open: false,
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

export interface ReaderAtoms extends Disposable {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly stateAtom: Atom.Atom<ReaderState>;
  readonly documentAtom: Atom.Atom<ReaderDocument | null>;
  readonly outlineAtom: Atom.Atom<ShownOutline>;
  readonly labelsAtom: Atom.Writable<readonly string[] | null>;
  readonly revealAtom: Atom.Writable<boolean>;
  readonly pageThemeAtom: Atom.Writable<PageTheme>;
  readonly passageAtom: Atom.Writable<PassageNotice | null>;
  readonly contributedAtom: Atom.Writable<Contributed>;
  write<A>(atom: Atom.Writable<A>, value: A): void;
  readonly state: Observable<ReaderState>;
  readonly document: Observable<ReaderDocument | null>;
  readonly selected: Observable<TextSelectionState>;
  readonly contributed: Observable<Contributed>;
  update(change: (state: ReaderState) => ReaderState): void;
  setDocument(document: ReaderDocument | null): void;
  setOutline(change: Partial<OutlineSources>): void;
  setSelected(selected: TextSelectionState): void;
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
  const stateAtom = Atom.make(initialReaderState);
  const documentAtom = Atom.make<ReaderDocument | null>(null);
  const outlineSourcesAtom = Atom.make<OutlineSources>(unreadOutline);
  const outlineAtom = Atom.make((get) => shownOutline(get(outlineSourcesAtom)));
  const selectedAtom = Atom.make<TextSelectionState>(null);
  const labelsAtom = Atom.make<readonly string[] | null>(null);
  const revealAtom = Atom.make(false);
  const pageThemeAtom = Atom.make<PageTheme>(plainPage);
  const passageAtom = Atom.make<PassageNotice | null>(null);
  const contributedAtom = Atom.make(nothingContributed);
  const held = [
    registry.mount(stateAtom),
    registry.mount(documentAtom),
    registry.mount(selectedAtom),
    registry.mount(outlineAtom),
    registry.mount(labelsAtom),
    registry.mount(revealAtom),
    registry.mount(pageThemeAtom),
    registry.mount(passageAtom),
    registry.mount(contributedAtom),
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
    documentAtom,
    outlineAtom,
    labelsAtom,
    revealAtom,
    pageThemeAtom,
    passageAtom,
    contributedAtom,
    write: (atom, value) => {
      if (live && registry.get(atom) !== value) registry.set(atom, value);
    },
    state,
    document,
    selected,
    contributed,
    update: (change) => {
      if (!live) return;
      const current = registry.get(stateAtom);
      const next = change(current);
      if (next !== current) registry.set(stateAtom, next);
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
    setSelected: (value) => {
      if (live && registry.get(selectedAtom) !== value) {
        registry.set(selectedAtom, value);
      }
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
