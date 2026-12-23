import { Effect } from "effect";

import { readMaxItemID } from "./candidate-set.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { ITEM_ID_WINDOW_SIZE, itemIdWindow } from "./scan-page.ts";
import { topPapersByActivity } from "./sql/topPapersByActivity.sql";
import type { TopPapersByDateRow } from "./sql/topPapersByDate.sql";
import { topPapersByDate } from "./sql/topPapersByDate.sql";

import { jsonList } from "#queries/_shared.ts";

export interface TopPapersPage {
  readonly libraryIDs: readonly number[];
  readonly limit: number;
}

export interface TopPapers {
  readonly rows: readonly {
    readonly itemID: number;
    readonly libraryID: number;
    readonly sortKey: number | null;
  }[];
  readonly totalCount: number;
}

function newestFirst(a: TopPapersByDateRow, b: TopPapersByDateRow): number {
  if (a.date !== b.date) return (b.date ?? -Infinity) - (a.date ?? -Infinity);
  return a.key < b.key ? -1 : 1;
}

export const readTopPapersByDate = Effect.fnUntraced(function* (
  field: "dateAdded" | "dateModified",
  { libraryIDs, limit }: TopPapersPage,
): Effect.fn.Return<TopPapers, ItemQueryReaderError, ItemQueryDatabase> {
  const maxItemID = yield* readMaxItemID;
  let rows: TopPapersByDateRow[] = [];
  let totalCount = 0;
  for (let after = 0; after < maxItemID; after += ITEM_ID_WINDOW_SIZE) {
    const window = yield* readRows(
      "top-papers-by-date",
      topPapersByDate({
        field,
        libraryIDs: jsonList(libraryIDs),
        ...itemIdWindow(after),
        limit,
      }),
    );
    totalCount += window[0]?.papers ?? 0;
    rows = [...rows, ...window].sort(newestFirst).slice(0, limit);
  }
  return {
    rows: rows.map((row) => ({ ...row, sortKey: row.date })),
    totalCount,
  };
});

export const readTopPapersByActivity = (
  uses: readonly {
    readonly libraryID: number;
    readonly key: string;
    readonly use: number;
  }[],
  { libraryIDs, limit }: TopPapersPage,
): Effect.Effect<TopPapers, ItemQueryReaderError, ItemQueryDatabase> =>
  Effect.map(
    readRows(
      "top-papers-by-activity",
      topPapersByActivity({
        uses: JSON.stringify(
          uses.map(({ libraryID, key, use }) => [libraryID, key, use]),
        ),
        libraryIDs: jsonList(libraryIDs),
        limit,
      }),
    ),
    (rows) => ({
      rows: rows.map((row) => ({ ...row, sortKey: row.activity })),
      totalCount: rows[0]?.papers ?? 0,
    }),
  );
