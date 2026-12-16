import { Effect } from "effect";

import type {
  DatasetSearch,
  FoundCount,
  FoundUnits,
  QuerySearch,
  SearchCursor,
  SearchHit,
  SearchIndexCoverage,
  SearchIndexState,
  SearchKind,
  SearchRequest,
} from "./search.ts";
import { foundNothing, ItemQuerySearch, searchIndexes } from "./search.ts";

export interface SearchRow {
  readonly rank: number;
  readonly libraryID: number;
  readonly hits: readonly SearchHit[];
}

export interface SearchSet {
  readonly rows: Map<number, SearchRow>;
  readonly indexes: QuerySearch["indexes"];
  readonly request: SearchRequest;
  readonly search: DatasetSearch;
  readonly next: SearchCursor | null;
  readonly nextRank: number;
}

const placed = (search: DatasetSearch, hits: readonly SearchHit[]) =>
  hits.flatMap((hit, place) => {
    const row = search.row(hit);
    return row === null ? [] : [{ row, place, hit }];
  });

export const readSearchSet = Effect.fnUntraced(function* (
  search: DatasetSearch,
  request: SearchRequest,
) {
  const port = yield* ItemQuerySearch;
  const found = port
    ? yield* port.find(request)
    : foundNothing(request.kinds, { _tag: "Unavailable", reason: "index" });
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
      indexes: found.indexes,
      request,
      search,
      next: found.next,
      nextRank: found.hits.length,
    };
  });
});

const COUNTED_COVERAGE: ReadonlySet<string> = new Set([
  "index",
  "state",
  "cut",
]);

/**
 * atLeast of the count of the matches that a search read from an index with this coverage, or null when the count is neither exact nor a lower bound. It is an allow-list: a coverage with a key that it does not name, such as longPhrase or droppedTerms, or with a state that it does not name gives null.
 */
function countAtLeast(coverage: SearchIndexCoverage): boolean | null {
  if (Object.keys(coverage).some((key) => !COUNTED_COVERAGE.has(key)))
    return null;
  const { state, cut } = coverage;
  if (state._tag === "Ready" && !state.updating) return cut;
  return state._tag === "Building" ? true : null;
}

export function hitsByKind(
  set: SearchSet,
  itemIDs: Iterable<number>,
): Partial<Record<SearchKind, FoundCount>> {
  const readings = new Map(
    set.indexes.map((coverage) => [coverage.index, countAtLeast(coverage)]),
  );
  const atLeastOf = (kind: SearchKind) =>
    readings.get(searchIndexes([kind])[0]!) ?? null;
  const counts = new Map<SearchKind, number>(
    set.request.kinds.flatMap((kind) =>
      atLeastOf(kind) === null ? [] : [[kind, 0]],
    ),
  );
  for (const itemID of itemIDs)
    for (const { kind } of set.rows.get(itemID)!.hits) {
      const count = counts.get(kind);
      if (count !== undefined) counts.set(kind, count + 1);
    }
  return Object.fromEntries(
    counts
      .entries()
      .map(([kind, count]) => [kind, { count, atLeast: atLeastOf(kind)! }]),
  );
}

const merged = (
  first: SearchIndexState,
  later: SearchIndexState,
): SearchIndexState =>
  first._tag !== "Ready"
    ? first
    : later._tag !== "Ready"
      ? later
      : { _tag: "Ready", updating: first.updating || later.updating };

const deeper = (
  indexes: QuerySearch["indexes"],
  found: FoundUnits,
): QuerySearch["indexes"] =>
  indexes.map((coverage) => {
    const read = found.indexes.find(({ index }) => index === coverage.index);
    return read === undefined || read.state._tag === "Unavailable"
      ? coverage
      : {
          ...coverage,
          state: merged(coverage.state, read.state),
          cut: read.cut,
        };
  });

const unitOf = (hit: SearchHit) => `${hit.kind} ${hit.itemID}`;

const unread = (known: readonly SearchHit[], found: readonly SearchHit[]) => {
  const seen = new Set(known.map(unitOf));
  return found.filter((hit) => {
    const unit = unitOf(hit);
    if (seen.has(unit)) return false;
    seen.add(unit);
    return true;
  });
};

export const readSearchBelow = Effect.fnUntraced(function* (set: SearchSet) {
  const port = yield* ItemQuerySearch;
  if (port === null || set.next === null) return { set, added: [] };
  const found = yield* port.findNext(set.request, set.next);
  return yield* Effect.sync(() => {
    const added: number[] = [];
    for (const [row, places] of Map.groupBy(
      placed(set.search, found.hits),
      (place) => place.row,
    )) {
      const known = set.rows.get(row);
      const hits = unread(
        known?.hits ?? [],
        places.map((place) => place.hit),
      );
      if (known) {
        set.rows.set(row, { ...known, hits: [...known.hits, ...hits] });
        continue;
      }
      set.rows.set(row, {
        rank: set.nextRank + places[0]!.place,
        libraryID: hits[0]!.libraryID,
        hits,
      });
      added.push(row);
    }
    return {
      set: {
        ...set,
        indexes: deeper(set.indexes, found),
        next: found.next,
        nextRank: set.nextRank + found.hits.length,
      } satisfies SearchSet,
      added,
    };
  });
});
