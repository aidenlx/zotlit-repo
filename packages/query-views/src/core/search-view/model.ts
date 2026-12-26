import type { SearchFault } from "#core/search-input/fault.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import type { CitationTerm, MatchRange, QuerySearch } from "@zotlit/item-query";
import { searchHasWords } from "@zotlit/item-query";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";

import type { HitKind, SearchSort } from "./tables.ts";

import { caretPlace, searchInUse } from "#core/search-input/caret.ts";
import { searchFault } from "#core/search-input/fault.ts";

/** What the person chose in the view. */
export interface AskInput {
  readonly typed: string;
  /** The caret in the typed text; its end when absent. */
  readonly caret?: number;
  readonly kinds: readonly HitKind[];
  readonly sort: SearchSort;
}

export interface Ask extends AskInput {
  /** The search that the engine reads: the typed text without each key that has nothing after it. */
  readonly search: string;
  /** The caret was in the value of a key, so the person can still type on it. */
  readonly inValue: boolean;
}

export const askOf = ({
  typed,
  caret = typed.length,
  kinds,
  sort,
}: AskInput): Ask => ({
  typed,
  search: searchInUse(typed),
  inValue: caretPlace(typed, caret)._tag === "Value",
  kinds,
  sort,
});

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
      readonly anchor: DurableAnchor<PdfLocator>;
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
  readonly terms: readonly (readonly CitationTerm[])[];
  readonly matched: number;
  readonly matchedAtLeast: boolean;
  readonly more: boolean;
}

export type SearchViewState =
  | { readonly _tag: "Empty" }
  | {
      readonly _tag: "Asking";
      readonly ask: Ask;
      readonly shown: Shown | null;
      readonly previewed?: true;
      /** The last whole answer. First rows can stand in its place in `shown`. */
      readonly whole?: Shown | null;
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
  /** The first rows of the answer, without the PDF pages and the letters inside a word, while the read of the whole answer goes on. */
  | { readonly _tag: "Previewed"; readonly shown: Shown }
  | { readonly _tag: "Answered"; readonly shown: Shown }
  | { readonly _tag: "Failed"; readonly ask: Ask; readonly fault: Diagnostic }
  | { readonly _tag: "Extended"; readonly from: Shown; readonly to: Shown };

export const EMPTY: SearchViewState = { _tag: "Empty" };

export const isBlank = ({ search }: Ask) => search.trim() === "";

/** True when the search looks for words, not only for conditions. */
export const hasWords = ({ search }: Ask) => searchHasWords(search);

export const shownOf = (state: SearchViewState): Shown | null =>
  state._tag === "Empty" ? null : state.shown;

export const wholeOf = (state: SearchViewState): Shown | null =>
  (state._tag === "Asking" ? state.whole : null) ?? shownOf(state);

export const sameAsk = (a: Ask, b: Ask) =>
  a.typed === b.typed &&
  a.sort === b.sort &&
  a.kinds.length === b.kinds.length &&
  a.kinds.every((kind) => b.kinds.includes(kind));

const continues = (a: Ask, b: Ask) =>
  sameAsk(a, { ...b, typed: a.typed }) &&
  (a.typed.startsWith(b.typed) || b.typed.startsWith(a.typed));

function withLaterHits(first: Paper, before: Paper | undefined): Paper {
  if (before === undefined || before.matchCount <= first.matchCount)
    return first;
  const keys = new Set(first.hits.map(({ key }) => key));
  return {
    ...before,
    title: first.title,
    hits: [
      ...first.hits,
      ...before.hits.filter(({ key }) => !keys.has(key)),
    ].slice(0, Math.max(first.hits.length, before.hits.length)),
  };
}

/** The first rows, then what only the last whole answer has: with one letter more or less, most of it comes back with the rest of the answer, so it must not go in between. */
function withLaterRows(first: Shown, whole: Shown | null): Shown {
  if (whole === null || first.more || !continues(first.ask, whole.ask))
    return first;
  const before = new Map(whole.papers.map((paper) => [paper.key, paper]));
  const papers = first.papers.map((paper) => {
    const later = withLaterHits(paper, before.get(paper.key));
    before.delete(paper.key);
    return later;
  });
  return { ...first, papers: [...papers, ...before.values()] };
}

export function searchViewStep(
  state: SearchViewState,
  event: SearchViewEvent,
): SearchViewState {
  switch (event._tag) {
    case "Asked":
      return isBlank(event.ask)
        ? EMPTY
        : {
            _tag: "Asking",
            ask: event.ask,
            shown: shownOf(state),
            whole: wholeOf(state),
          };
    case "Previewed":
      return state._tag === "Asking" && state.ask === event.shown.ask
        ? {
            ...state,
            shown: withLaterRows(event.shown, wholeOf(state)),
            previewed: true,
          }
        : state;
    case "Answered":
      return state._tag === "Asking" && state.ask === event.shown.ask
        ? { _tag: "Answered", ask: state.ask, shown: event.shown }
        : state;
    case "Failed": {
      if (state._tag !== "Asking" || state.ask !== event.ask) return state;
      const fault = searchFault(state.ask.typed);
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
