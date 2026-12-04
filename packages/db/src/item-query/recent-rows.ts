import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { defineStatement } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";

export interface RecentRow {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
  readonly activity: number | null;
}

const columns = () => ({
  itemID: sql<number>`d.itemID`.mapWith(Number),
  libraryID: sql<number>`d.libraryID`.mapWith(Number),
  key: sql<string>`d.key`,
  activity: sql<number | null>`d.activity`.mapWith(Number),
});

const topRows = defineStatement<{ libraryIDs: string; limit: number }>(
  "recent-top-rows",
  { readsSearchRows: true },
)((db, { placeholder }) =>
  db
    .select(columns())
    .from(sql`itemIndexItems as d`)
    .where(
      sql`d.libraryID in (select value from json_each(${placeholder("libraryIDs")}))`,
    )
    .orderBy(sql`d.activity desc`, sql`d.key`)
    .limit(placeholder("limit")),
);

export function readRecentTopRows(page: {
  readonly libraryIDs: readonly number[];
  readonly limit: number;
}): Effect.Effect<RecentRow[], ItemQueryReaderError, ItemQueryDatabase> {
  return topRows.all({
    libraryIDs: JSON.stringify(page.libraryIDs),
    limit: page.limit,
  });
}

const usedRows = defineStatement<{ keys: string }>("recent-used-rows", {
  readsSearchRows: true,
})((db, { placeholder }) =>
  db
    .select(columns())
    .from(
      sql`json_each(${placeholder("keys")}) as j cross join itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0`,
    ),
);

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
  return usedRows.all({
    keys: JSON.stringify(keys.map(({ libraryID, key }) => [libraryID, key])),
  });
}

const rowCount = defineStatement<{ libraryIDs: string }>("recent-row-count", {
  readsSearchRows: true,
})((db, { placeholder }) =>
  db
    .select({ rows: sql<number>`count(*)`.mapWith(Number) })
    .from(sql`itemIndexItems as d`)
    .where(
      sql`d.libraryID in (select value from json_each(${placeholder("libraryIDs")}))`,
    ),
);

export function readRecentRowCount(
  libraryIDs: readonly number[],
): Effect.Effect<number, ItemQueryReaderError, ItemQueryDatabase> {
  return Effect.map(
    rowCount.all({ libraryIDs: JSON.stringify(libraryIDs) }),
    (rows) => rows[0]?.rows ?? 0,
  );
}
