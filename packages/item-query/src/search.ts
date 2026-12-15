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
  | {
      readonly _tag: "Ready";
      /** True: this index can lack changes of its source, because the source writes them now or because the last update of the index failed. A later read can find more. */
      readonly updating: boolean;
    }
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
  next: null,
});

export interface QuerySearch {
  readonly terms: readonly SearchTerm[];
  readonly indexes: readonly SearchIndexCoverage[];
}

export interface DatasetSearch {
  readonly kinds: readonly SearchKind[];
  readonly row: (hit: SearchHit) => number | null;
}

/** For each index that has matches that a read did not reach: where the next read of the index starts. */
export interface SearchCursor {
  /** The rowid below which the matches are. The rowid of an item is its itemID, so a changed item keeps its place. */
  readonly items?: number;
  /** The rowid below which the matches are, and the highest rowid of the first read. The writer gives a changed unit a rowid above each old one. */
  readonly units?: { readonly below: number; readonly above: number };
}

export interface FoundUnits {
  readonly hits: readonly SearchHit[];
  readonly indexes: readonly SearchIndexCoverage[];
  /** Where the read of the next matches starts; null when the read reached each match. */
  readonly next: SearchCursor | null;
}

export interface SearchRequest {
  readonly terms: readonly SearchTerm[];
  readonly kinds: readonly SearchKind[];
  readonly libraryIDs: readonly number[];
}

/** A text of a search unit: item: title, shortTitle, creators, venue, year; annotation: text, comment; abstract: abstract. */
export type SearchField =
  | "title"
  | "shortTitle"
  | "creators"
  | "venue"
  | "year"
  | "text"
  | "comment"
  | "abstract";

export type MatchRange = readonly [start: number, end: number];

export interface FieldMarks {
  readonly field: SearchField;
  /** The whole stored text of the field. */
  readonly text: string;
  /** The UTF-16 offsets in the text of what the terms match, in order, with no overlap. */
  readonly ranges: readonly MatchRange[];
}

export interface UnitMarks {
  readonly pageLabel: string | null;
  /** Each field of the unit that has text, with or without ranges. */
  readonly fields: readonly FieldMarks[];
}

export interface MarksRequest {
  readonly terms: readonly SearchTerm[];
  readonly units: readonly Pick<
    SearchHit,
    "kind" | "itemID" | "key" | "libraryID"
  >[];
}

export interface SearchPort {
  /** The hits of the newest window of matches of each index. */
  readonly find: (request: SearchRequest) => Effect.Effect<FoundUnits>;
  /** The hits of the next window of matches of each index of the cursor, below its rowid, and the coverage of those indexes only. The read that reaches the last match of the unit index also reads the window above the first read, where a write after the first read puts a unit. */
  readonly findBelow: (
    request: SearchRequest,
    cursor: SearchCursor,
  ) => Effect.Effect<FoundUnits>;
  /** The marks of each unit of the request, in its order. A unit that the port cannot read gives no field. */
  readonly marks: (
    request: MarksRequest,
  ) => Effect.Effect<readonly UnitMarks[]>;
}

export const ItemQuerySearch = Context.Reference<SearchPort | null>(
  "@zotlit/item-query/ItemQuerySearch",
  { defaultValue: () => null },
);
