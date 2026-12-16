import type { SearchFault } from "#core/search-input/fault.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import type {
  FoundCount,
  MatchRange,
  QuerySearch,
  SearchKind,
} from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";

import type { HitKind, SearchSort } from "./tables.ts";
import { INDEX_OF_KIND } from "./tables.ts";

import { searchFault } from "#core/search-input/fault.ts";

export interface Ask {
  readonly text: string;
  readonly kinds: readonly HitKind[];
  readonly sort: SearchSort;
}

export interface Marked {
  readonly text: string;
  readonly ranges: readonly MatchRange[];
}

export type Hit =
  | {
      readonly kind: "annotation";
      readonly key: string;
      readonly color: string | null;
      readonly colorName: string | null;
      readonly text: Marked;
      readonly comment: Marked;
      readonly pageLabel: string | null;
      readonly pageIndex: number | null;
      readonly attachmentKey: string;
    }
  | { readonly kind: "abstract"; readonly key: string; readonly text: Marked }
  | { readonly kind: "match"; readonly key: string; readonly text: Marked };

export interface PaperMeta {
  readonly creators: string | null;
  readonly year: number | null;
}

export interface Paper {
  readonly key: string;
  readonly title: Marked;
  readonly meta: PaperMeta;
  readonly pdf: boolean;
  readonly matchCount: number;
  readonly hits: readonly Hit[];
  readonly listed: number;
  readonly exhausted: boolean;
}

export type Counts = Partial<Record<SearchKind, FoundCount>>;

export interface Shown {
  readonly ask: Ask;
  readonly papers: readonly Paper[];
  readonly search: QuerySearch | null;
  readonly matched: number;
  readonly more: boolean;
  /** The counts of the last answer of the same Ask for the kinds that the engine does not count while their index updates. */
  readonly kept?: Counts;
}

export type SearchViewState =
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Asking"; readonly ask: Ask; readonly shown: Shown | null }
  | { readonly _tag: "Answered"; readonly ask: Ask; readonly shown: Shown }
  /** The reader refused the text: the field marks it. */
  | {
      readonly _tag: "Faulted";
      readonly ask: Ask;
      readonly fault: SearchFault;
      readonly shown: Shown | null;
    }
  /** The read failed for a cause outside the text, such as a Zotero database that cannot be read. It keeps the code of the failure and no sentence of the engine. */
  | {
      readonly _tag: "Unread";
      readonly ask: Ask;
      readonly code: Diagnostic["code"];
      readonly shown: Shown | null;
    };

export type SearchViewEvent =
  | { readonly _tag: "Asked"; readonly ask: Ask }
  | { readonly _tag: "Answered"; readonly shown: Shown }
  | { readonly _tag: "Failed"; readonly ask: Ask; readonly fault: Diagnostic }
  | { readonly _tag: "Extended"; readonly from: Shown; readonly to: Shown }
  /** The library that the view reads changed: the counts of the shown answer are of another library, so no later answer keeps them. */
  | { readonly _tag: "SourceChanged" };

export const EMPTY: SearchViewState = { _tag: "Empty" };

export const isBlank = (text: string) => text.trim() === "";

export const shownOf = (state: SearchViewState): Shown | null =>
  state._tag === "Empty" ? null : state.shown;

export const countsOf = (shown: Shown): Counts => ({
  ...shown.kept,
  ...shown.search?.found,
});

export const sameAsk = (a: Ask, b: Ask) =>
  a.text === b.text &&
  a.sort === b.sort &&
  a.kinds.length === b.kinds.length &&
  a.kinds.every((kind) => b.kinds.includes(kind));

const updating = (search: QuerySearch | null, kind: SearchKind) =>
  search?.indexes.some(
    ({ index, state }) =>
      index === INDEX_OF_KIND[kind] && state._tag === "Ready" && state.updating,
  ) ?? false;

function withKept(last: Shown | null, next: Shown): Shown {
  const was =
    last !== null && sameAsk(last.ask, next.ask) ? countsOf(last) : {};
  const kept = SEARCH_KINDS.flatMap((kind) => {
    const count = was[kind];
    return count !== undefined &&
      next.search?.found?.[kind] === undefined &&
      updating(next.search, kind)
      ? [[kind, count] as const]
      : [];
  });
  return kept.length === 0 && next.kept === undefined
    ? next
    : { ...next, kept: Object.fromEntries(kept) };
}

function withoutCounts({ kept: _kept, ...shown }: Shown): Shown {
  if (shown.search === null) return shown;
  const { found: _found, ...search } = shown.search;
  return { ...shown, search };
}

export function searchViewStep(
  state: SearchViewState,
  event: SearchViewEvent,
): SearchViewState {
  switch (event._tag) {
    case "Asked":
      return isBlank(event.ask.text)
        ? EMPTY
        : { _tag: "Asking", ask: event.ask, shown: shownOf(state) };
    case "Answered":
      return state._tag === "Asking" && state.ask === event.shown.ask
        ? {
            _tag: "Answered",
            ask: state.ask,
            shown: withKept(state.shown, event.shown),
          }
        : state;
    case "Failed": {
      if (state._tag !== "Asking" || state.ask !== event.ask) return state;
      const fault = searchFault(state.ask.text);
      return fault === null
        ? {
            _tag: "Unread",
            ask: state.ask,
            code: event.fault.code,
            shown: state.shown,
          }
        : { _tag: "Faulted", ask: state.ask, fault, shown: state.shown };
    }
    case "Extended":
      return state._tag !== "Empty" && state.shown === event.from
        ? { ...state, shown: withKept(event.from, event.to) }
        : state;
    case "SourceChanged":
      return state._tag === "Empty" || state.shown === null
        ? state
        : { ...state, shown: withoutCounts(state.shown) };
  }
}

export const askAgain = (state: SearchViewState): Ask | null =>
  state._tag === "Empty" ? null : { ...state.ask };
