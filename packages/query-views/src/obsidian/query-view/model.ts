import type { SearchReading } from "#core/search-input/field.ts";
import type { Effect } from "effect";
import { Option, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";

import type { NoticeMessage } from "@zotlit/obsidian-kit/notifier.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";

import { NO_RESULTS } from "./results.ts";
import type { QueryView, QueryViewState } from "./view.tsx";

import { canEnter, isUnsaved } from "#core/query-view/typed-search.ts";

export const INITIAL_QUERY_STATE: QueryViewState = {
  file: null,
  saved: null,
  typed: null,
  problems: [],
  textWarnings: [],
  phase: "idle",
  results: null,
  failure: null,
  saveFailed: false,
  defaults: {},
};

export const makeQueryViewModel = () => ({
  state: Atom.make(INITIAL_QUERY_STATE),
  wanted: Atom.make<string | null>(null),
});
export type QueryViewModel = ReturnType<typeof makeQueryViewModel>;

export const holdQueryViewModel = (
  registry: ViewRegistryHandle,
  model: QueryViewModel,
): (() => void) => {
  const releases = [registry.mount(model.state), registry.mount(model.wanted)];
  return () => {
    for (const release of releases) release();
  };
};

const savedQueryView = Schema.Struct({
  view: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
});
export const readSavedQueryViewName = (state: unknown): string | null =>
  Option.getOrNull(
    Option.flatMap(Schema.decodeUnknownOption(savedQueryView)(state), (saved) =>
      Option.fromNullishOr(saved.view),
    ),
  );

export const patchQueryState =
  (
    patch:
      | Partial<QueryViewState>
      | ((state: QueryViewState) => Partial<QueryViewState>),
  ) =>
  (state: QueryViewState): QueryViewState => {
    const next = typeof patch === "function" ? patch(state) : patch;
    return Object.entries(next).every(([key, value]) =>
      Object.is(state[key as keyof QueryViewState], value),
    )
      ? state
      : { ...state, ...next };
  };

export function queryStateHandle(
  registry: ViewRegistryHandle,
  model: QueryViewModel,
) {
  function setState(
    patch:
      | QueryViewState
      | Partial<QueryViewState>
      | ((state: QueryViewState) => QueryViewState | Partial<QueryViewState>),
    replace?: false,
  ): void;
  function setState(
    state: QueryViewState | ((state: QueryViewState) => QueryViewState),
    replace: true,
  ): void;
  function setState(
    patch:
      | QueryViewState
      | Partial<QueryViewState>
      | ((state: QueryViewState) => QueryViewState | Partial<QueryViewState>),
    replace?: boolean,
  ): void {
    registry.update(model.state, (state) =>
      replace
        ? typeof patch === "function"
          ? (patch(state) as QueryViewState)
          : (patch as QueryViewState)
        : patchQueryState(patch)(state),
    );
  }
  return {
    getState: () => registry.get(model.state),
    getInitialState: () => INITIAL_QUERY_STATE,
    setState,
    subscribe: (
      listener: (state: QueryViewState, previous: QueryViewState) => void,
    ) => {
      let previous = registry.get(model.state);
      return registry.subscribe(model.state, (state) => {
        const before = previous;
        previous = state;
        listener(state, before);
      });
    },
  };
}

export const shownFile = (s: QueryViewState) => s.file;
export const savedView = (s: QueryViewState) => s.saved;
export const shownView = (s: QueryViewState) =>
  s.saved && (s.typed?.view ?? s.saved);
export const phaseOf = (s: QueryViewState) => s.phase;
export const defaultsOf = (s: QueryViewState) => s.defaults;
export const resultsOf = (s: QueryViewState) => s.results;
export const recordsOf = (s: QueryViewState) =>
  (s.results ?? NO_RESULTS).records;
export const matchedOf = (s: QueryViewState) => s.results?.matched ?? 0;
export const rankedOf = (s: QueryViewState) => s.results?.ranked ?? false;
export const groupsOf = (s: QueryViewState) => (s.results ?? NO_RESULTS).groups;
export const warningsOf = (s: QueryViewState) =>
  (s.results ?? NO_RESULTS).warnings;
export const searchReadingOf = (s: QueryViewState): SearchReading | null =>
  s.typed ? s.typed.answer : (s.results?.search ?? null);
export const isSearchUnsaved = (s: QueryViewState) =>
  isUnsaved(s.typed, s.saved);
export const givesAnswers = ({ phase }: QueryViewState) =>
  phase !== "idle" && phase !== "failed";
/** What saves the unsaved search. A new run keeps the failure of the last one until its result, so the step stays the same while a person types. */
export const saveStepOf = (s: QueryViewState): "enter" | "fix-view" | null => {
  if (!isUnsaved(s.typed, s.saved)) return null;
  const answers = givesAnswers(s) && s.failure === null;
  return canEnter(s.typed.text, answers) ? "enter" : "fix-view";
};
export const isSearched = (s: QueryViewState) =>
  s.typed !== null || s.saved?.search !== undefined;
export const searchTextOf = (s: QueryViewState) =>
  s.typed?.text ?? s.saved?.search ?? "";

export function useQueryViewState<T>(
  view: QueryView,
  selector: (state: QueryViewState) => T,
): T {
  const selected = useMemo(
    () => Atom.map(view.model.state, selector),
    [view, selector],
  );
  return useSyncExternalStore(
    (listener) => view.registry.subscribe(selected, listener),
    () => view.registry.get(selected),
    () => view.registry.get(selected),
  );
}

export type QueryTaskRunner = <E>(
  task: Effect.Effect<void, E, ViewServices>,
  failed?: () => NoticeMessage | undefined,
) => () => void;

const QueryTaskContext = createContext<QueryTaskRunner | null>(null);
export const QueryTaskProvider = QueryTaskContext.Provider;

export function useQueryTask(): QueryTaskRunner {
  const run = useContext(QueryTaskContext);
  if (!run)
    throw new Error("useQueryTask must be used within QueryTaskProvider");
  return run;
}
