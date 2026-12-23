import { it } from "@effect/vitest";
import { Context, Effect, Layer, DateTime } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import { findLibraryID } from "@zotlit/db/__fixtures__/internals";
import { openParityPair, PARITY_USER } from "@zotlit/db/replica/parity-pair";
import type { ItemQueryRequest } from "@zotlit/item-query";
import {
  expectLibraryPageLikeScan,
  LIBRARY_PAGE_FIELDS,
  readersOfQuery,
} from "@zotlit/item-query/library-page";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";

import {
  FAKE_API_URL,
  fakeApiFetch,
  nodeWebApiSource,
} from "#__fixtures__/web-api.ts";
import { Connection } from "#worker/connection.ts";

const epochMillis = (iso: string) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

const LIBRARY = hostLibrary();
const GROUP_ID = 4815;
const root = mkdtempSync(join(tmpdir(), "zotlit-library-page-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const openReplica = Effect.gen(function* () {
  const pair = openParityPair();
  yield* Effect.addFinalizer(() => Effect.sync(() => pair[Symbol.dispose]()));
  const api = new FakeZoteroApi({ ...PARITY_USER, baseUrl: FAKE_API_URL });
  api.loadLibraries(pair.records);
  const key = newApiKey();
  api.addKey(key, READ_ALL_ACCESS);
  const context = yield* Layer.build(
    nodeWebApiSource(
      { api, key, fetch: fakeApiFetch(api) },
      {
        directory: mkdtempSync(join(root, "replica-")),
        searchTokenizer: { library: LIBRARY!, version: 1 },
      },
    ),
  );
  const connection = Context.get(context, Connection);
  yield* connection.refresh;
  return { api, connection };
});

const borrowed = <A, E, R>(
  connection: Connection["Service"],
  read: (
    client: Effect.Success<Connection["Service"]["borrow"]>,
    libraries: {
      readonly personal: ItemQueryRequest["libraries"][number];
      readonly group: ItemQueryRequest["libraries"][number];
    },
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.flatMap(connection.borrow, (client) =>
      read(client, {
        personal: { libraryID: 1, groupID: null },
        group: {
          libraryID: findLibraryID(client, {
            type: "group",
            groupID: GROUP_ID,
          })!,
          groupID: GROUP_ID,
        },
      }),
    ),
  );

const page = (
  libraries: ItemQueryRequest["libraries"],
  rest: Partial<ItemQueryRequest> = {},
): ItemQueryRequest => ({
  libraries,
  fields: [...LIBRARY_PAGE_FIELDS],
  sort: [{ field: "lastActivity", direction: "desc" }],
  limit: 3,
  ...rest,
});

describe.skipIf(LIBRARY === null)("the library page on the replica", () => {
  it.effect(
    "orders the search rows and the Uses as the scan does",
    () =>
      Effect.gen(function* () {
        const { api, connection } = yield* openReplica;
        for (const library of [api.user, api.groups.get(GROUP_ID)!])
          library.updateItem("ART2FULL", {
            dateAdded: "2040-01-01T00:00:00Z",
          });
        yield* connection.refresh;
        yield* borrowed(connection, (client, { personal, group }) =>
          Effect.gen(function* () {
            const activity = (key: string) =>
              Number(
                client.get<{ activity: number }>(
                  `select activity from itemIndexItems where libraryID = 1 and key = '${key}'`,
                )!.activity,
              );
            const uses = {
              TIE2BBBB: epochMillis("2050-01-01T00:00:00Z"),
              TIE2CCCC: epochMillis("2001-01-01T00:00:00Z"),
              PDF2LIVE: epochMillis("2050-01-02T00:00:00Z"),
              GRP2BK22g4815: epochMillis("2050-01-01T00:00:00Z"),
              TRS2SHED: epochMillis("2060-01-01T00:00:00Z"),
              ABSNT234: epochMillis("2060-01-01T00:00:00Z"),
              ABSNT234g4815: epochMillis("2060-01-01T00:00:00Z"),
              TIE2AAAA: activity("TIE2AAAA"),
              ART2FULL: epochMillis("2050-01-03T00:00:00Z"),
            };
            const allAtOnce = Object.fromEntries(
              client
                .all<{ key: string }>(
                  "select key from itemIndexItems where libraryID = 1",
                )
                .map(({ key }) => [key, epochMillis("2070-01-01T00:00:00Z")]),
            );
            const both = [personal, group];
            for (const libraries of [both, [personal], [group]])
              for (const limit of [1, 2, 3, 5, 1000])
                for (const used of [undefined, uses, allAtOnce])
                  yield* expectLibraryPageLikeScan(
                    client,
                    page(libraries, { limit, ...(used && { uses: used }) }),
                  );
            const top = (yield* expectLibraryPageLikeScan(
              client,
              page(both, { limit: 1 }),
            )) as { rows: { indexedKey: string }[]; truncated: boolean };
            expect(top.rows.map((row) => row.indexedKey)).toEqual(["ART2FULL"]);
            expect(top.truncated).toBe(true);
            const tie = (yield* expectLibraryPageLikeScan(
              client,
              page(both, { limit: 2 }),
            )) as { rows: { indexedKey: string }[] };
            expect(tie.rows.map((row) => row.indexedKey)).toEqual([
              "ART2FULL",
              "ART2FULLg4815",
            ]);
            const used = (yield* expectLibraryPageLikeScan(
              client,
              page(both, { limit: 1000, uses }),
            )) as {
              rows: {
                indexedKey: string;
                values: { lastActivitySource: string };
              }[];
              truncated: boolean;
            };
            expect(used.truncated).toBe(false);
            expect(
              used.rows
                .filter((row) => row.values.lastActivitySource === "use")
                .map((row) => row.indexedKey)
                .sort(),
            ).toEqual(["ART2FULL", "GRP2BK22g4815", "TIE2AAAA", "TIE2BBBB"]);
          }),
        );
      }).pipe(Effect.scoped),
    60_000,
  );

  it.effect(
    "takes the scan for a filter, a group, no limit, another order, or a source that does not hold current search rows",
    () =>
      Effect.gen(function* () {
        const { connection } = yield* openReplica;
        yield* borrowed(connection, (client, { personal, group }) =>
          Effect.gen(function* () {
            const base = page([personal, group]);
            const ordered = yield* readersOfQuery(client, base);
            expect(ordered.readers).toEqual(
              expect.arrayContaining([
                "top-papers-by-activity",
                "activity-signals",
              ]),
            );
            expect(ordered.readers).not.toContain("scan-page");
            for (const request of [
              { ...base, filter: "title != null" },
              { ...base, group: "itemType" },
              { ...base, limit: null },
              {
                ...base,
                sort: [{ field: "lastActivity", direction: "asc" }],
              },
              {
                ...base,
                sort: [
                  { field: "lastActivity", direction: "desc" },
                  { field: "title", direction: "asc" },
                ],
              },
            ] satisfies ItemQueryRequest[]) {
              const { readers } = yield* readersOfQuery(client, request);
              expect(readers, JSON.stringify(request)).not.toContain(
                "top-papers-by-activity",
              );
            }
            const local = yield* readersOfQuery(client, base, {
              recentRows: false,
            });
            expect(local.readers).not.toContain("top-papers-by-activity");
            expect(local.readers).toContain("scan-page");
            expect(local.result).toEqual(ordered.result);
          }),
        );
      }).pipe(Effect.scoped),
    60_000,
  );

  it.effect(
    "holds the order of the scan after each later sync of a child note, a new annotation, a trashed item and its restore",
    () =>
      Effect.gen(function* () {
        const { api, connection } = yield* openReplica;
        const recentRows = yield* connection.recentRows!;
        expect(recentRows).toBe(true);
        const uses = {
          TIE2BBBB: epochMillis("2050-01-01T00:00:00Z"),
        };
        const first = () =>
          borrowed(connection, (client, { personal, group }) =>
            Effect.map(
              expectLibraryPageLikeScan(
                client,
                page([personal, group], { uses }),
              ),
              (result) =>
                (
                  result as {
                    rows: {
                      indexedKey: string;
                      values: { lastActivitySource: string };
                    }[];
                  }
                ).rows.map((row) => [
                  row.indexedKey,
                  row.values.lastActivitySource,
                ]),
            ),
          );
        yield* first();
        api.user.updateItem("NTE2CHLD", {
          note: "<p>Edited after the first sync</p>",
          dateModified: "2051-01-01T00:00:00Z",
        });
        yield* connection.refresh;
        expect((yield* first())[0]).toEqual(["ART2FULL", "note"]);
        api.user.putItem({
          key: "ANN2LATE",
          itemType: "annotation",
          parentItem: "PDF2LIVE",
          annotationType: "highlight",
          annotationText: "Added after the first sync",
          annotationColor: "#ffd400",
          annotationSortIndex: "00000|000000|00000",
          annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
          dateAdded: "2052-01-01T00:00:00Z",
          dateModified: "2052-01-01T00:00:00Z",
          tags: [],
          relations: {},
        });
        yield* connection.refresh;
        expect((yield* first())[0]).toEqual(["ART2FULL", "annotation"]);
        api.user.trashItem("ART2FULL");
        yield* connection.refresh;
        expect((yield* first()).map(([key]) => key)).not.toContain("ART2FULL");
        api.user.restoreItem("ART2FULL");
        yield* connection.refresh;
        expect((yield* first())[0]).toEqual(["ART2FULL", "annotation"]);
      }).pipe(Effect.scoped),
    60_000,
  );
});
