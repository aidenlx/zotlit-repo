import type { SearchFault } from "#core/search-input/fault.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import type { MatchRange, QuerySearch } from "@zotlit/item-query";

import type { HitKind, SearchSort } from "./tables.ts";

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
      readonly type: string;
      readonly color: string | null;
      readonly colorName: string | null;
      readonly text: Marked;
      readonly comment: Marked;
      readonly pageLabel: string | null;
      readonly pageIndex: number | null;
      readonly attachmentKey: string;
    }
  | {
      readonly kind: "page";
      readonly key: string;
      readonly text: Marked;
      readonly pageLabel: string | null;
      readonly pageIndex: number;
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

export interface Shown {
  readonly ask: Ask;
  readonly papers: readonly Paper[];
  readonly search: QuerySearch | null;
  readonly matched: number;
  readonly more: boolean;
}

export type SearchViewState =
  | { readonly _tag: "Empty" }
  | {
      readonly _tag: "Asking";
      readonly ask: Ask;
      readonly shown: Shown | null;
      /** The rows are of this Ask, without the PDF pages. */
      readonly previewed?: true;
    }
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
  /** The answer without the PDF pages, while their read goes on. */
  | { readonly _tag: "Previewed"; readonly shown: Shown }
  | { readonly _tag: "Answered"; readonly shown: Shown }
  | { readonly _tag: "Failed"; readonly ask: Ask; readonly fault: Diagnostic }
  | { readonly _tag: "Extended"; readonly from: Shown; readonly to: Shown };

export const EMPTY: SearchViewState = { _tag: "Empty" };

export const isBlank = (text: string) => text.trim() === "";

export const shownOf = (state: SearchViewState): Shown | null =>
  state._tag === "Empty" ? null : state.shown;

export const sameAsk = (a: Ask, b: Ask) =>
  a.text === b.text &&
  a.sort === b.sort &&
  a.kinds.length === b.kinds.length &&
  a.kinds.every((kind) => b.kinds.includes(kind));

/** The first rows do not know the state of the PDF pages: while ZotLit reads the PDFs, the line of the answer before stays, so that it does not go and come back at each key. */
function withReadingPdfs(shown: Shown, before: Shown | null): Shown {
  const reading = before?.search?.indexes.find(
    ({ index, state }) => index === "pages" && state._tag === "Building",
  );
  const { search } = shown;
  return reading === undefined || search === null
    ? shown
    : {
        ...shown,
        search: { ...search, indexes: [...search.indexes, reading] },
      };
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
    case "Previewed":
      return state._tag === "Asking" && state.ask === event.shown.ask
        ? {
            ...state,
            shown: withReadingPdfs(event.shown, state.shown),
            previewed: true,
          }
        : state;
    case "Answered":
      return state._tag === "Asking" && state.ask === event.shown.ask
        ? { _tag: "Answered", ask: state.ask, shown: event.shown }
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
        ? { ...state, shown: event.to }
        : state;
  }
}

export const askAgain = (state: SearchViewState): Ask | null =>
  state._tag === "Empty" ? null : { ...state.ask };
