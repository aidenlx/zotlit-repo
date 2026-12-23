import { Effect } from "effect";
import { expect } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { ItemQueryDatabase, ItemQueryStatementObserver } from "@zotlit/db/item-query";
import type { ItemQueryReader } from "@zotlit/db/item-query";

import { ITEMS } from "#query-items.ts";
import { consumeQuery } from "#query.ts";
import type { QueryRow } from "#request.ts";
import type { ItemQueryRequest } from "#request.ts";
import { ItemQueryTuning, PRODUCTION_TUNING } from "#tuning.ts";

export const LIBRARY_PAGE_FIELDS = [
  "title",
  "lastActivity",
  "lastActivitySource",
] as const;

export function readersOfQuery(
  client: ZoteroDatabase,
  request: ItemQueryRequest,
  { recentRows = true, forceScan = false } = {},
) {
  return Effect.gen(function* () {
    const readers: ItemQueryReader[] = [];
    const result = yield* consumeQuery(ITEMS, request, (summary) => {
      const { groups: _groups, ...metadata } = summary;
      const rows: QueryRow[] = [];
      return Effect.succeed({
        write: (chunk: readonly QueryRow[]) =>
          Effect.sync(() => rows.push(...chunk)),
        end: Effect.sync(() => ({ ...metadata, rows })),
      });
    }).pipe(
      Effect.provideService(ItemQueryStatementObserver, (run) => {
        readers.push(run.reader);
      }),
      Effect.provideService(ItemQueryTuning, {
        ...PRODUCTION_TUNING,
        forceScan,
      }),
      Effect.provideService(ItemQueryDatabase, {
        client,
        ...(recentRows && { recentRows }),
      }),
    );
    return { result: JSON.parse(JSON.stringify(result)) as unknown, readers };
  });
}

export function expectLibraryPageLikeScan(
  client: ZoteroDatabase,
  request: ItemQueryRequest,
) {
  return Effect.gen(function* () {
    const ordered = yield* readersOfQuery(client, request);
    const scanned = yield* readersOfQuery(client, request, { forceScan: true });
    expect(ordered.readers).toContain("top-papers-by-activity");
    expect(scanned.readers).not.toContain("top-papers-by-activity");
    expect(ordered.result).toEqual(scanned.result);
    return ordered.result;
  });
}
