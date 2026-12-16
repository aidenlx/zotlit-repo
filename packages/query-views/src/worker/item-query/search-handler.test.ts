import type {
  SearchAnswer,
  SearchDatabase,
  SearchReads,
  SearchReadsOptions,
} from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import {
  followLocalSearchIndex,
  writeLocalSearchStep,
} from "@zotlit/db/search";
import type { QueryDataset, SortSpec } from "@zotlit/item-query";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import { searchSource } from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import {
  layerAbsentItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";

import {
  answeredResult,
  answeredRows,
  FIXTURE_LIBRARY,
  holdUnitBuild,
  indexedKeyOf,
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

const rowsOf = (
  dataset: QueryDataset,
  request: Parameters<SearchReads["query"]>[1],
) => Effect.map(query(dataset, request), (answer) => answeredRows(answer));

const READY = { _tag: "Ready", updating: false } as const;

const indexesOf = (dataset: QueryDataset, state: unknown, cut = false) =>
  (dataset === ITEMS ? ["items", "units"] : ["units"]).map((index) => ({
    index,
    state,
    cut,
  }));

const hitRows = (
  database: SearchDatabase,
  dataset: QueryDataset,
  answer: SearchAnswer,
) =>
  answer.found
    .flatMap(({ hits }) => hits)
    .map((hit) =>
      indexedKeyOf(
        database.sqlite,
        dataset === ITEMS
          ? hit.parentItemID
          : dataset === ANNOTATIONS
            ? hit.itemID
            : hit.attachmentID!,
      ),
    );

const itemIDOf = (database: SearchDatabase, key: string, libraryID: number) =>
  (
    database.sqlite
      .prepare("select itemID from items where key = ? and libraryID = ?")
      .get(key, libraryID) as { itemID: number }
  ).itemID;

function reviseField(database: SearchDatabase, itemID: number, field: string) {
  const fieldID = "(select fieldID from fieldsCombined where fieldName = ?)";
  const { lastInsertRowid } = database.sqlite
    .prepare(
      `insert into itemDataValues (value) select v.value || ' (revised)' from itemData as d
        cross join itemDataValues as v on v.valueID = d.valueID
        where d.itemID = ? and d.fieldID = ${fieldID}`,
    )
    .run(itemID, field);
  database.sqlite
    .prepare(
      `update itemData set valueID = ? where itemID = ? and fieldID = ${fieldID}`,
    )
    .run(lastInsertRowid, itemID, field);
}

function writeChanges(database: SearchDatabase, itemIDs: readonly number[]) {
  database.sqlite.exec(`update libraries set clientVersion = clientVersion + 1;
    update items set clientDateModified = '2030-01-01 00:00:00', synced = 0,
      clientVersion = (select clientVersion from libraries as l where l.libraryID = items.libraryID)
      where itemID in (${itemIDs.join(", ")})`);
  const follow = followLocalSearchIndex(database.db, searchSource(database.db));
  while (writeLocalSearchStep(database.db, follow, 500) > 0);
}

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
                indexes: indexesOf(dataset, READY),
                found,
              },
            });
          }),
      );

      it.effect.each([
        {
          dataset: ITEMS,
          search: '"literature review"',
          filter: 'library == "personal"',
          rows: ["ART2FULL", "CNF2TEXT"],
        },
        {
          dataset: ANNOTATIONS,
          search: "formatted",
          filter: 'type == "highlight" || type == "underline"',
          rows: ["ANN2LINK", "ANN2UNDR", "ANN2GRUPg4815"],
        },
        {
          dataset: ATTACHMENTS,
          search: "研究方法",
          filter: 'library == "group:4815"',
          rows: ["PDF2GRUPg4815"],
        },
      ])(
        "keeps the rows of the search for which the filter holds on $dataset.id",
        ({ dataset, search, filter, rows }) =>
          Effect.map(rowsOf(dataset, { search, filter }), (found) =>
            expect(found).toEqual(rows),
          ),
      );

      const SORTS: readonly (readonly SortSpec[])[] = [
        [{ field: "dateModified", direction: "desc" }],
        [{ field: "key", direction: "asc" }],
        [
          { field: "dateAdded", direction: "asc" },
          { field: "key", direction: "desc" },
        ],
      ];

      it.effect.each([
        { dataset: ITEMS, search: "exact" },
        { dataset: ANNOTATIONS, search: "formatted" },
        { dataset: ATTACHMENTS, search: "excerpt" },
      ])(
        "orders the rows of a search on $dataset.id by each sort as the same sort orders them with no search",
        ({ dataset, search }) =>
          Effect.gen(function* () {
            const searched = yield* rowsOf(dataset, { search });
            const found = new Set(searched);
            expect(found.size).toBeGreaterThan(1);
            for (const sort of [...SORTS, dataset.defaultSort]) {
              const all = yield* rowsOf(dataset, { sort });
              const sorted = yield* rowsOf(dataset, { search, sort });
              expect({ sort, rows: sorted }).toEqual({
                sort,
                rows: all.filter((row) => found.has(row)),
              });
            }
          }),
      );

      it.effect.each([
        { dataset: ITEMS, search: "exact -group" },
        { dataset: ANNOTATIONS, search: "formatted" },
        { dataset: ATTACHMENTS, search: "研究方法" },
      ])(
        "puts each row of $dataset.id at the place of its first hit for relevance, and reverses that order for relevance descending",
        ({ dataset, search }) =>
          Effect.gen(function* () {
            const { database } = yield* SearchScenario;
            const ascending = yield* query(dataset, { search });
            const descending = yield* query(dataset, {
              search,
              sort: [{ field: "relevance", direction: "desc" }],
            });
            const placed = [...new Set(hitRows(database, dataset, ascending))];
            expect(placed.length).toBeGreaterThan(1);
            expect({
              ascending: answeredRows(ascending),
              descending: answeredRows(descending),
            }).toEqual({ ascending: placed, descending: placed.toReversed() });
          }),
      );

      it.effect.each([
        { dataset: ITEMS, rows: ["ART2FULL", "ART2FULLg4815"] },
        { dataset: ANNOTATIONS, rows: ["ANN2BAD2", "ANN2IMAG"] },
        { dataset: ATTACHMENTS, rows: ["PDF2LINK", "PDF2LIVE"] },
      ])(
        "gives the first rows by relevance under a limit on $dataset.id, and says that the answer is truncated",
        ({ dataset, rows }) =>
          Effect.map(
            query(dataset, { search: "formatted", limit: 2 }),
            (answer) => {
              const result = answeredResult(answer);
              expect({
                rows: result.rows!.map((row) => row.indexedKey),
                truncated: result.truncated,
              }).toEqual({ rows, truncated: dataset !== ITEMS });
            },
          ),
      );

      it.effect(
        "matches a term of 4 letters as the exact word, and the last term of 5 letters as a prefix",
        () =>
          Effect.gen(function* () {
            expect({
              draw: yield* rowsOf(ITEMS, { search: "draw" }),
              drawn: yield* rowsOf(ITEMS, { search: "drawn" }),
              quoted: yield* rowsOf(ITEMS, { search: '"metho"' }),
              notLast: yield* rowsOf(ITEMS, { search: "metho everyone" }),
            }).toEqual({
              draw: ["UNI2CDE2"],
              drawn: ["ART2FULL", "BK2MNTH2"],
              quoted: [],
              notLast: [],
            });
          }),
      );

      it.effect(
        "matches all terms in one unit: a creator and a word of an annotation together find no row, and an excluded word removes only the units that hold it",
        () =>
          Effect.gen(function* () {
            expect({
              record: (yield* rowsOf(ITEMS, {
                search: "lovelace exact",
              })).toSorted(),
              apart: yield* rowsOf(ITEMS, { search: "lovelace sampling" }),
              filtered: yield* rowsOf(ITEMS, {
                search: "sampling",
                filter:
                  'creators.filter(value.contains("Lovelace")).length > 0',
              }),
              excluded: yield* rowsOf(ITEMS, { search: "exact -group" }),
            }).toEqual({
              record: ["ART2FULL", "ART2FULLg4815"],
              apart: [],
              filtered: ["ART2FULL"],
              excluded: ["ART2FULL", "ART2FULLg4815", "TIE2AAAA"],
            });
          }),
      );
    });

    layer(
      scenario({
        itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow: 1 }),
      }),
      {
        timeout: 60_000,
      },
    )((it) => {
      it.effect.each([ITEMS, ANNOTATIONS, ATTACHMENTS])(
        "gives each row of the bounded set with limit all on %s, and says that the index cut its answer",
        (dataset) =>
          Effect.map(query(dataset, { search: "研究方法" }), (answer) => {
            const result = answeredResult(answer);
            expect({
              rows: result.rows!.length,
              hits: answer.found.flatMap(({ hits }) => hits).length,
              indexes: result.search!.indexes,
            }).toEqual({
              rows: 1,
              hits: 1,
              indexes: [{ index: "units", state: READY, cut: true }]
                .map((units) =>
                  dataset === ITEMS
                    ? [{ index: "items", state: READY, cut: false }, units]
                    : [units],
                )
                .flat(),
            });
          }),
      );

      it.effect.each([
        {
          dataset: ITEMS,
          rows: ["ART2FULL", "ART2FULLg4815", "RPT2NDTE"],
          hits: 5,
        },
        {
          dataset: ANNOTATIONS,
          rows: ["ANL2TEXT", "ANL2UNDR", "ANN2CJK2g4815"],
          hits: 3,
        },
        { dataset: ATTACHMENTS, rows: ["PDF2GRUPg4815", "PDF2LINK"], hits: 3 },
      ])(
        "reads the matches below a window of one match in turns while the rows do not pass the limit on $dataset.id, gives each row, and says that no index cut its answer",
        ({ dataset, rows, hits }) =>
          Effect.map(
            query(dataset, { search: "研究方法", limit: 50 }),
            (answer) => {
              const result = answeredResult(answer);
              expect({
                rows: result.rows!.map((row) => row.indexedKey).toSorted(),
                hits: answer.found.flatMap(({ hits }) => hits).length,
                indexes: result.search!.indexes,
              }).toEqual({ rows, hits, indexes: indexesOf(dataset, READY) });
            },
          ),
      );
    });

    const BUILDING_ITEMS = { _tag: "Building", done: 3, total: 9 } as const;

    layer(
      scenario({ itemIndex: BUILDING_ITEMS }, ({ sqlite }) =>
        holdUnitBuild(sqlite, 13),
      ),
      { timeout: 60_000 },
    )((it) => {
      it.effect.each([
        { dataset: ITEMS, rows: ["CHP2YEAR", "BK2MNTH2"] },
        { dataset: ANNOTATIONS, rows: [] },
        { dataset: ATTACHMENTS, rows: [] },
      ])(
        "gives the rows of the units so far on $dataset.id while the unit index of the replica builds, and says that each index builds",
        ({ dataset, rows }) =>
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
            const answered = yield* query(dataset, { search: "sampling" });
            const result = answeredResult(answered);
            expect({
              rows: result.rows!.map((row) => row.indexedKey),
              indexes: result.search!.indexes,
            }).toEqual({
              rows,
              indexes: [
                ...(dataset === ITEMS
                  ? [{ index: "items", state: BUILDING_ITEMS, cut: false }]
                  : []),
                { index: "units", state: units, cut: false },
              ],
            });
          }),
      );
    });

    it.effect.each([
      {
        write: "a unit below the cursor and its paper",
        change: (database: SearchDatabase) => {
          const annotation = itemIDOf(database, "ANN2HGHT", 1);
          database.sqlite
            .prepare(
              "update itemAnnotations set comment = comment || ' again' where itemID = ?",
            )
            .run(annotation);
          const paper = itemIDOf(database, "ART2FULL", 1);
          reviseField(database, paper, "title");
          writeChanges(database, [annotation, paper]);
        },
      },
      {
        write: "a unit that the first read gave",
        change: (database: SearchDatabase) => {
          const book = itemIDOf(database, "GRP2BK22", 2);
          reviseField(database, book, "abstractNote");
          writeChanges(database, [book]);
        },
      },
    ])(
      "gives each match once when a write between two reads changes $write, and says that no index cut its answer",
      ({ change }) =>
        Effect.gen(function* () {
          const database = yield* Effect.acquireDisposable(
            Effect.sync(openSearchDatabase),
          );
          let written = false;
          const reads = yield* searchReads(database.db, {
            itemSearch: layerFullTextItemSearch({
              slipTerms: 8,
              unitWindow: 1,
            }),
            beforeReadBelow: Effect.sync(() => {
              if (written) return;
              written = true;
              change(database);
            }),
          });
          const answer = yield* reads.query(ITEMS, {
            search: "exact",
            fields: ["matchCount"],
            limit: 50,
          });
          const result = answeredResult(answer);
          expect({
            written,
            rows: result.rows!.map((row) => [
              row.indexedKey,
              row.values.matchCount,
            ]),
            indexes: result.search!.indexes,
          }).toEqual({
            written: true,
            rows: [
              ["ART2FULLg4815", 2],
              ["GRP2BK22g4815", 1],
              ["ART2FULL", 2],
              ["TIE2AAAA", 1],
            ],
            indexes: indexesOf(ITEMS, READY),
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    layer(scenario({ itemSearch: layerAbsentItemSearch }), { timeout: 60_000 })(
      (it) => {
        it.effect.each([ITEMS, ANNOTATIONS, ATTACHMENTS])(
          "answers that each index of %s is unavailable with no Search Tokenizer, with no row and no failure",
          (dataset) =>
            Effect.map(query(dataset, { search: "sampling" }), (answer) => {
              const result = answeredResult(answer);
              expect({
                rows: result.rows,
                indexes: result.search!.indexes,
              }).toEqual({
                rows: [],
                indexes: indexesOf(dataset, {
                  _tag: "Unavailable",
                  reason: "search-tokenizer",
                }),
              });
            }),
        );
      },
    );
  },
);
