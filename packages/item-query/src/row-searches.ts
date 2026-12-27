import { Effect } from "effect";

import { readAnnotationCopies } from "@zotlit/db/item-query";

import type { RowSearch } from "./search-matches.ts";
import { NO_MARKS, rowMatch } from "./search-matches.ts";
import type { SearchSet } from "./search-set.ts";
import type { SearchHit } from "./search.ts";
import { ItemQuerySearch, matchesOfHit, PAGE_KIND } from "./search.ts";
import { shownHits } from "./shown-hits.ts";

const shownHitsOf = Effect.fnUntraced(function* (
  rows: readonly (readonly SearchHit[])[],
  otherMatchesShown: number,
) {
  const annotations = rows
    .map((hits) =>
      hits.flatMap(({ kind, itemID }) =>
        kind === "annotation" ? [itemID] : [],
      ),
    )
    .filter(({ length }) => length > 1);
  const copies = yield* readAnnotationCopies(annotations);
  const copied = new Set(copies);
  return rows.map((hits) => shownHits(hits, copied, otherMatchesShown));
});

/** One marks() call reads the texts of the shown hits of the chunk. */
export const readRowSearches = Effect.fnUntraced(function* (
  search: SearchSet,
  itemIDs: readonly number[],
  {
    otherMatchesShown,
    rowsWithPageText,
  }: { readonly otherMatchesShown: number; readonly rowsWithPageText: number },
) {
  const rows = itemIDs.map((itemID) => search.rows.get(itemID)?.hits ?? []);
  const shown =
    otherMatchesShown === 0
      ? rows.map(() => [])
      : yield* shownHitsOf(rows, otherMatchesShown);
  const isRead = ({ kind }: SearchHit, row: number) =>
    kind !== PAGE_KIND || row < rowsWithPageText;
  const units = shown.flatMap((hits, row) =>
    hits.filter((hit) => isRead(hit, row)),
  );
  const { terms } = search.request;
  const port = yield* ItemQuerySearch;
  const marks =
    port === null || units.length === 0
      ? []
      : yield* port.marks({
          terms,
          units: units.map(({ kind, itemID, key, libraryID, pageIndex }) => ({
            kind,
            itemID,
            key,
            libraryID,
            ...(pageIndex !== undefined && { pageIndex }),
          })),
        });
  return yield* Effect.sync(() => {
    let place = 0;
    return rows.map((hits, index): RowSearch => ({
      matchCount: hits.reduce((sum, hit) => sum + matchesOfHit(hit), 0),
      matchCountAtLeast: hits.some((hit) => hit.cutInFile),
      matches: shown[index]!.map((hit) =>
        rowMatch(
          hit,
          isRead(hit, index) ? (marks[place++] ?? NO_MARKS) : null,
          terms,
        ),
      ),
    }));
  });
});
