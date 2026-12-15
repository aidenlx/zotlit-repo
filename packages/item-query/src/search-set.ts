import { Effect } from "effect";

import type {
  DatasetSearch,
  FoundUnits,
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
  readonly rows: ReadonlyMap<number, SearchRow>;
  readonly terms: SearchRequest["terms"];
  readonly indexes: FoundUnits["indexes"];
}

export const readSearchSet = Effect.fnUntraced(function* (
  search: DatasetSearch,
  request: Omit<SearchRequest, "kinds">,
) {
  const port = yield* ItemQuerySearch;
  const found = port
    ? yield* port.find({ ...request, kinds: search.kinds })
    : foundNothing(search.kinds, { _tag: "Unavailable", reason: "index" });
  return yield* Effect.sync((): SearchSet => {
    const placed = found.hits.flatMap((hit, rank) => {
      const row = search.row(hit);
      return row === null ? [] : [{ row, rank, hit }];
    });
    const rows = new Map<number, SearchRow>();
    for (const [row, places] of Map.groupBy(placed, (place) => place.row))
      rows.set(row, {
        rank: places[0]!.rank,
        libraryID: places[0]!.hit.libraryID,
        hits: places.map((place) => place.hit),
      });
    return { rows, terms: request.terms, indexes: found.indexes };
  });
});
