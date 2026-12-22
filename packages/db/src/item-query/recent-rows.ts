import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";
import { recentRowCount } from "./sql/recentRowCount.sql";
import { recentTopRows } from "./sql/recentTopRows.sql";
import { recentUsedRows } from "./sql/recentUsedRows.sql";

import { jsonList } from "#queries/_shared.ts";

export interface RecentRow {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
  readonly activity: number | null;
}

export function readRecentTopRows(page: {
  readonly libraryIDs: readonly number[];
  readonly limit: number;
}): Effect.Effect<RecentRow[], ItemQueryReaderError, ItemQueryDatabase> {
  return readRows(
    "recent-top-rows",
    recentTopRows({
      libraryIDs: jsonList(page.libraryIDs),
      limit: page.limit,
    }),
  );
}

export function readRecentUsedRows(
  keys: readonly { readonly libraryID: number; readonly key: string }[],
): Effect.Effect<RecentRow[], ItemQueryReaderError, ItemQueryDatabase> {
  if (keys.length > SCAN_PAGE_SIZE)
    return cannotFail(
      `Item Query reads used rows in chunks of at most ${SCAN_PAGE_SIZE} keys`,
      new RangeError(
        `A used-row chunk holds at most ${SCAN_PAGE_SIZE} keys, not ${keys.length}.`,
      ),
    );
  if (keys.length === 0) return Effect.succeed([]);
  return readRows(
    "recent-used-rows",
    recentUsedRows({
      keys: JSON.stringify(keys.map(({ libraryID, key }) => [libraryID, key])),
    }),
  );
}

export function readRecentRowCount(
  libraryIDs: readonly number[],
): Effect.Effect<number, ItemQueryReaderError, ItemQueryDatabase> {
  return Effect.map(
    readRows(
      "recent-row-count",
      recentRowCount({ libraryIDs: jsonList(libraryIDs) }),
    ),
    (rows) => rows[0]?.rows ?? 0,
  );
}
