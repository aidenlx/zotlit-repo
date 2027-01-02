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
  readonly standalone: readonly {
    readonly itemID: number;
    readonly libraryID: number;
  }[];
}

function newestFirst(a: TopPapersByDateRow, b: TopPapersByDateRow): number {
  if (a.date !== b.date) return (b.date ?? -Infinity) - (a.date ?? -Infinity);
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return 0;
}

const readDateWindow = (
  field: "dateAdded" | "dateModified",
  { libraryIDs, limit }: TopPapersPage,
  afterItemID: number,
) =>
  readRows(
    "top-papers-by-date",
    topPapersByDate({
      field,
      libraryIDs: jsonList(libraryIDs),
      ...itemIdWindow(afterItemID),
      limit,
    }),
  );

export const readTopPapersByDate = Effect.fnUntraced(function* (
  field: "dateAdded" | "dateModified",
  page: TopPapersPage,
): Effect.fn.Return<TopPapers, ItemQueryReaderError, ItemQueryDatabase> {
  const maxItemID = yield* readMaxItemID;
  let rows: TopPapersByDateRow[] = [];
  let totalCount = 0;
  for (let after = 0; after < maxItemID; after += ITEM_ID_WINDOW_SIZE) {
    const window = yield* readDateWindow(field, page, after);
    totalCount += window[0]?.papers ?? 0;
    rows = [...rows, ...window].sort(newestFirst).slice(0, page.limit);
  }
  return {
    rows: rows.map((row) => ({ ...row, sortKey: row.date })),
    totalCount,
    standalone: [],
  };
});

/** The IDs of all top-level items of the Libraries. Items of one date follow their keys, and items of one key follow `libraryIDs`. */
export const readTopLevelItemsNewestFirst = Effect.fnUntraced(function* (
  libraryIDs: readonly number[],
): Effect.fn.Return<number[], ItemQueryReaderError, ItemQueryDatabase> {
  const page = { libraryIDs, limit: ITEM_ID_WINDOW_SIZE };
  const maxItemID = yield* readMaxItemID;
  const windows: TopPapersByDateRow[][] = [];
  for (let after = 0; after < maxItemID; after += ITEM_ID_WINDOW_SIZE) {
    const window = yield* readDateWindow("dateModified", page, after);
    windows.push(window);
    yield* Effect.yieldNow;
  }
  const compare = (a: TopPapersByDateRow, b: TopPapersByDateRow) => {
    const order = newestFirst(a, b);
    return order === 0
      ? libraryIDs.indexOf(a.libraryID) - libraryIDs.indexOf(b.libraryID)
      : order;
  };
  return yield* Effect.sync(() =>
    windows
      .flat()
      .sort(compare)
      .map(({ itemID }) => itemID),
  );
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
    (rows) => {
      const papers = rows.filter((row) => row.isStandalone === 0);
      return {
        rows: papers.map((row) => ({ ...row, sortKey: row.activity })),
        totalCount: papers[0]?.papers ?? 0,
        standalone: rows.filter((row) => row.isStandalone === 1),
      };
    },
  );
