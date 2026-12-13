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
