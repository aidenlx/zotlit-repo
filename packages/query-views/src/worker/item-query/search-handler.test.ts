import type {
  SearchDatabase,
  SearchReads,
  SearchReadsOptions,
} from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import type { QueryDataset } from "@zotlit/item-query";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";

import {
  answeredResult,
  FIXTURE_LIBRARY,
  holdUnitBuild,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";

class SearchScenario extends Context.Service<
  SearchScenario,
  { readonly database: SearchDatabase; readonly reads: SearchReads }
>()("zotlit/query-views/SearchScenario") {}

const scenario = (
  options?: SearchReadsOptions,
  prepare?: (database: SearchDatabase) => void,
) =>
  Layer.effect(SearchScenario)(
    Effect.gen(function* () {
      const database = yield* Effect.acquireDisposable(
        Effect.sync(() => {
          const opened = openSearchDatabase();
          prepare?.(opened);
          return opened;
        }),
      );
      return { database, reads: yield* searchReads(database.db, options) };
    }),
  );

const query = (
  dataset: QueryDataset,
  request: Parameters<SearchReads["query"]>[1],
) =>
  Effect.flatMap(Effect.service(SearchScenario), ({ reads }) =>
    reads.query(dataset, { fields: [], limit: null, ...request }),
  );

const READY = { _tag: "Ready", updating: false } as const;

const indexesOf = (dataset: QueryDataset) =>
  (dataset === ITEMS ? ["items", "units"] : ["units"]).map((index) => ({
    index,
    state: READY,
    cut: false,
  }));

const ONE = { count: 1, atLeast: false } as const;

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `a search through the ItemQuery handler on the indexed scenario database${skip}`,
  () => {
    layer(scenario(), { timeout: 60_000 })((it) => {
      it.effect.each([
        {
          dataset: ITEMS,
          rows: ["CHP2YEAR", "ART2FULL", "BK2MNTH2"],
          found: { item: ONE, annotation: ONE, note: ONE, abstract: ONE },
        },
        {
          dataset: ANNOTATIONS,
          rows: ["ANN2HGHT"],
          found: { annotation: ONE },
        },
        {
          dataset: ATTACHMENTS,
          rows: ["PDF2LIVE"],
          found: { annotation: ONE },
        },
      ])(
        "gives the rows of the matched units on $dataset.id in the order of relevance, and the number of matches of each kind, with no row or match below an Item in the trash",
        ({ dataset, rows, found }) =>
          Effect.gen(function* () {
            const answered = yield* query(dataset, { search: "sampling" });
            const answer = answeredResult(answered);
            expect({
              rows: answer.rows!.map((row) => row.indexedKey),
              sort: answer.query.sort,
              search: answer.search,
            }).toEqual({
              rows,
              sort: [{ field: "relevance", direction: "asc" }],
              search: {
                terms: [[{ text: "sampling", quoted: false, excluded: false }]],
                conditions: [],
                filter: null,
                rest: "sampling",
                hints: [],
                indexes: indexesOf(dataset),
                found,
              },
            });
          }),
      );
    });

    const BUILDING_ITEMS = { _tag: "Building", done: 3, total: 9 } as const;

    layer(
      scenario({ itemIndex: BUILDING_ITEMS }, ({ sqlite }) =>
        holdUnitBuild(sqlite, 13),
      ),
      { timeout: 60_000 },
    )((it) => {
      it.effect(
        "gives the rows of the units so far while each index builds, and says how far each one is",
        () =>
          Effect.gen(function* () {
            const { database } = yield* SearchScenario;
            const count = (sql: string) =>
              (database.sqlite.prepare(sql).get() as { count: number }).count;
            const units = {
              _tag: "Building",
              done: count(
                "select count(*) as count from items where itemID <= 13",
              ),
              total: count("select count(*) as count from items"),
            };
            const answered = yield* query(ITEMS, { search: "sampling" });
            const result = answeredResult(answered);
            expect({
              rows: result.rows!.map((row) => row.indexedKey),
              indexes: result.search!.indexes,
            }).toEqual({
              rows: ["CHP2YEAR", "BK2MNTH2"],
              indexes: [
                { index: "items", state: BUILDING_ITEMS, cut: false },
                { index: "units", state: units, cut: false },
              ],
            });
          }),
      );
    });
  },
);
