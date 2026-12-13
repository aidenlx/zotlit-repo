import type { Effect } from "effect";
import { Context } from "effect";

import type { SearchTerm } from "@zotlit/shared/search-string";

export const SEARCH_KINDS = ["item", "annotation", "abstract"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchHit {
  readonly kind: SearchKind;
  readonly key: string;
  readonly libraryID: number;
  readonly itemID: number;
  readonly attachmentID: number | null;
  readonly parentItemID: number;
}

export type SearchIndexState =
  | { readonly _tag: "Ready" }
  | { readonly _tag: "Building"; readonly done: number; readonly total: number }
  | {
      readonly _tag: "Unavailable";
      readonly reason: "search-tokenizer" | "sqlite-engine" | "index";
    };

export interface SearchIndexCoverage {
  readonly index: "items" | "units";
  readonly state: SearchIndexState;
  readonly cut: boolean;
}

export type SearchIndex = SearchIndexCoverage["index"];

const INDEX_OF_KIND: Readonly<Record<SearchKind, SearchIndex>> = {
  item: "items",
  annotation: "units",
  abstract: "units",
};

export function searchIndexes(kinds: readonly SearchKind[]): SearchIndex[] {
  return (["items", "units"] as const).filter((index) =>
    kinds.some((kind) => INDEX_OF_KIND[kind] === index),
  );
}

export const foundNothing = (
  kinds: readonly SearchKind[],
  state: SearchIndexState,
): FoundUnits => ({
  hits: [],
  indexes: searchIndexes(kinds).map((index) => ({ index, state, cut: false })),
});

export interface QuerySearch {
  readonly terms: readonly SearchTerm[];
  readonly indexes: readonly SearchIndexCoverage[];
}

export interface DatasetSearch {
  readonly kinds: readonly SearchKind[];
  readonly row: (hit: SearchHit) => number | null;
}

export interface FoundUnits {
  readonly hits: readonly SearchHit[];
  readonly indexes: readonly SearchIndexCoverage[];
}

export interface SearchRequest {
  readonly terms: readonly SearchTerm[];
  readonly kinds: readonly SearchKind[];
  readonly libraryIDs: readonly number[];
}

export interface SearchPort {
  readonly find: (request: SearchRequest) => Effect.Effect<FoundUnits>;
}

export const ItemQuerySearch = Context.Reference<SearchPort | null>(
  "@zotlit/item-query/ItemQuerySearch",
  { defaultValue: () => null },
);
