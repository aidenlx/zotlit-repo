import { Effect } from "effect";

import type { SearchTerm } from "@zotlit/shared/search-string";

import type {
  DatasetSearch,
  FoundUnits,
  QuerySearch,
  SearchCursor,
  SearchHit,
  SearchRequest,
} from "./search.ts";
import { foundNothing, ItemQuerySearch } from "./search.ts";

export interface SearchRow {
  readonly rank: number;
  readonly libraryID: number;
  readonly hits: readonly SearchHit[];
}

export interface SearchSet {
  /** The row of each hit so far; a read below the window adds to it. */
  readonly rows: Map<number, SearchRow>;
  readonly answer: QuerySearch;
  readonly request: SearchRequest;
  readonly search: DatasetSearch;
  /** Where the read of the next matches starts; null when the reads reached each match. */
  readonly next: SearchCursor | null;
  /** The rank of the next new row. */
  readonly ranks: number;
}

const placed = (search: DatasetSearch, hits: readonly SearchHit[]) =>
  hits.flatMap((hit, place) => {
    const row = search.row(hit);
    return row === null ? [] : [{ row, place, hit }];
  });

export const readSearchSet = Effect.fnUntraced(function* (
  search: DatasetSearch,
  terms: readonly SearchTerm[],
  libraryIDs: readonly number[],
) {
  const port = yield* ItemQuerySearch;
  const request: SearchRequest = { terms, kinds: search.kinds, libraryIDs };
  const found = port
    ? yield* port.find(request)
    : foundNothing(search.kinds, { _tag: "Unavailable", reason: "index" });
  return yield* Effect.sync((): SearchSet => {
    const rows = new Map<number, SearchRow>();
    for (const [row, places] of Map.groupBy(
      placed(search, found.hits),
      (place) => place.row,
    ))
      rows.set(row, {
        rank: places[0]!.place,
        libraryID: places[0]!.hit.libraryID,
        hits: places.map((place) => place.hit),
      });
    return {
      rows,
      answer: { terms, indexes: found.indexes },
      request,
      search,
      next: found.next,
      ranks: found.hits.length,
    };
  });
});

const deeper = (
  answer: QuerySearch,
  found: FoundUnits,
): QuerySearch["indexes"] =>
  answer.indexes.map((coverage) => {
    const read = found.indexes.find(({ index }) => index === coverage.index);
    return read === undefined || read.state._tag === "Unavailable"
      ? coverage
      : { ...coverage, cut: read.cut };
  });

/**
 * Reads the next matches below the cursor of the set. A hit of a known row joins that row, which keeps its rank; a new row ranks after each row before it. Gives the itemIDs of the new rows.
 */
export const readSearchBelow = Effect.fnUntraced(function* (set: SearchSet) {
  const port = yield* ItemQuerySearch;
  if (port === null || set.next === null) return { set, added: [] };
  const found = yield* port.findBelow(set.request, set.next);
  return yield* Effect.sync(() => {
    const added: number[] = [];
    for (const [row, places] of Map.groupBy(
      placed(set.search, found.hits),
      (place) => place.row,
    )) {
      const hits = places.map((place) => place.hit);
      const known = set.rows.get(row);
      if (known) {
        set.rows.set(row, { ...known, hits: [...known.hits, ...hits] });
        continue;
      }
      set.rows.set(row, {
        rank: set.ranks + places[0]!.place,
        libraryID: hits[0]!.libraryID,
        hits,
      });
      added.push(row);
    }
    return {
      set: {
        ...set,
        answer: { ...set.answer, indexes: deeper(set.answer, found) },
        next: found.next,
        ranks: set.ranks + found.hits.length,
      } satisfies SearchSet,
      added,
    };
  });
});
