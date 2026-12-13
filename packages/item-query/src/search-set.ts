import { Effect } from "effect";

import type { SearchTerm } from "@zotlit/shared/search-string";

import type { DatasetSearch, QuerySearch, SearchHit } from "./search.ts";
import { ItemQuerySearch, searchIndexes } from "./search.ts";

export interface SearchRow {
  /** The place of the first hit of the row in the relevance order of the hits. */
  readonly rank: number;
  readonly libraryID: number;
  readonly hits: readonly SearchHit[];
}

export interface SearchSet {
  /** The rows of the hits by Item ID. An Item ID names one row in one Library. */
  readonly rows: ReadonlyMap<number, SearchRow>;
  readonly answer: QuerySearch;
}

export const readSearchSet = Effect.fnUntraced(function* (
  search: DatasetSearch,
  terms: readonly SearchTerm[],
  libraryIDs: readonly number[],
) {
  const port = yield* ItemQuerySearch;
  const found = port
    ? yield* port.find({ terms, kinds: search.kinds, libraryIDs })
    : {
        hits: [],
        indexes: searchIndexes(search.kinds).map((index) => ({
          index,
          state: { _tag: "Unavailable", reason: "index" } as const,
          cut: false,
        })),
      };
  return yield* Effect.sync((): SearchSet => {
    const placed = found.hits.flatMap((hit, rank) => {
      const row = search.row(hit);
      return row === null ? [] : [{ row, rank, hit }];
    });
    const rows = new Map<number, SearchRow>();
    for (const [row, [first, ...more]] of Map.groupBy(
      placed,
      (place) => place.row,
    ))
      rows.set(row, {
        rank: first!.rank,
        libraryID: first!.hit.libraryID,
        hits: [first!.hit, ...more.map((place) => place.hit)],
      });
    return { rows, answer: { terms, indexes: found.indexes } };
  });
});
