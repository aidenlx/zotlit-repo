import { Cause, Exit } from "effect";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import type { SearchModelOptions } from "./__fixtures__/search-model.ts";
import { readSearchUnits, searchModel } from "./__fixtures__/search-model.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type {
  ItemQueryRequest,
  QueryDataset,
  QueryResult,
  SearchHit,
  SearchPort,
} from "./index.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  collectQuery,
  ItemQuerySearch,
  ITEMS,
} from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

const { personal, group } = SCENARIO_LIBRARIES;

const databases = new DisposableStack();
let scenario: ScenarioDatabase<NodeDatabaseClient>;
let annotated: ScenarioDatabase<NodeDatabaseClient>;

const ABSTRACT = "Sampling frames for wetland surveys";

beforeAll(() => {
  scenario = databases.use(openScenarioDatabase(connectClient));
  annotated = databases.use(
    openScenarioDatabase(connectClient, { annotations: true }),
  );
  const { lastInsertRowid } = annotated.sqlite
    .prepare("insert into itemDataValues (value) values (?)")
    .run(ABSTRACT);
  annotated.sqlite
    .prepare(
      `insert into itemData (itemID, fieldID, valueID) values (
        (select itemID from items where key = 'CHP2YEAR'),
        (select fieldID from fieldsCombined where fieldName = 'abstractNote'), ?)`,
    )
    .run(lastInsertRowid);
});

afterAll(() => {
  databases.dispose();
});

interface Setup {
  dataset?: QueryDataset;
  database?: ScenarioDatabase<NodeDatabaseClient>;
  port?: SearchPort | null;
  model?: SearchModelOptions;
  budgetBytes?: number;
}

async function outcome(request: ItemQueryRequest, setup: Setup = {}) {
  const { dataset = ITEMS, database = scenario } = setup;
  const port =
    setup.port === undefined
      ? searchModel(database.sqlite, setup.model)
      : setup.port;
  return runEffect(
    collectQuery(dataset, request).pipe(
      Effect.provideService(ItemQuerySearch, port),
    ),
    {
      client: database.db,
      budgetBytes: setup.budgetBytes,
      scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
    },
  );
}

async function failure(request: ItemQueryRequest) {
  const { exit, events } = await outcome(request);
  if (!Exit.isFailure(exit)) throw new Error("the query did not fail.");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw new Error(String(exit.cause));
  expect(events.filter((event) => event.type === "statement")).toEqual([]);
  return error.value;
}

async function result(
  request: ItemQueryRequest,
  setup?: Setup,
): Promise<QueryResult> {
  const { exit } = await outcome(request, setup);
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}

async function rows(
  request: Omit<ItemQueryRequest, "libraries">,
  setup?: Setup,
): Promise<string[]> {
  const { rows } = await result(
    { libraries: [personal, group], fields: [], ...request },
    setup,
  );
  return rows!.map((row) => row.indexedKey);
}

function fixedPort(
  database: ScenarioDatabase<NodeDatabaseClient>,
  units: readonly Pick<SearchHit, "kind" | "key" | "libraryID">[],
): SearchPort {
  const known = readSearchUnits(database.sqlite);
  const hits = units.map((unit) => {
    const found = known.find(
      (each) =>
        each.kind === unit.kind &&
        each.key === unit.key &&
        each.libraryID === unit.libraryID,
    );
    if (!found) throw new Error(`no search unit ${JSON.stringify(unit)}`);
    const { fields: _fields, pageLabel: _pageLabel, ...hit } = found;
    return hit;
  });
  return {
    marks: searchModel(database.sqlite).marks,
    find: () =>
      Effect.succeed({
        hits,
        indexes: [
          { index: "items", state: { _tag: "Ready" }, cut: false },
          { index: "units", state: { _tag: "Ready" }, cut: false },
        ],
      }),
  };
}

const READY = { _tag: "Ready" } as const;
const TERM = (text: string) => ({ text, quoted: false, excluded: false });

describe("the search of a request", () => {
  it.each(["", "   ", "-climate", '-"climate change"', "－model -data"])(
    "fails the search %j, which has no word to find, before it reads the database",
    async (search) => {
      const error = await failure({ libraries: [personal], search });

      expect(error).toMatchObject({
        _tag: "ItemQueryError",
        code: "invalid-search",
        location: { argument: "search" },
      });
    },
  );

  it("fails the sort field relevance with no search before it reads the database", async () => {
    const error = await failure({
      libraries: [personal],
      sort: [
        { field: "title", direction: "asc" },
        { field: "relevance", direction: "asc" },
      ],
    });

    expect(error).toMatchObject({
      _tag: "ItemQueryError",
      code: "relevance-without-search",
      location: { argument: "sort", index: 1, path: "sort[1].field" },
    });
  });

  it("sorts by relevance when the request has a search and no sort", async () => {
    const { query } = await result({
      libraries: [personal, group],
      search: "exact",
      fields: [],
    });

    expect(query).toMatchObject({
      search: "exact",
      sort: [{ field: "relevance", direction: "asc" }],
    });
  });

  it("keeps the sort that the request gives with a search", async () => {
    const { query } = await result({
      libraries: [personal],
      search: "exact",
      fields: [],
      sort: [{ field: "title", direction: "desc" }],
    });

    expect(query).toMatchObject({
      search: "exact",
      sort: [{ field: "title", direction: "desc" }],
    });
  });
});

describe("a search unit", () => {
  it("matches each word of the search in one unit", async () => {
    expect(await rows({ search: "lovelace exact" })).toEqual([
      "ART2FULL",
      "ART2FULLg4815",
    ]);
  });

  it("finds no row for a creator name and a word of an annotation together, which the filter answers", async () => {
    const byLovelace = 'creators.filter(value.contains("Lovelace")).length > 0';

    expect(await rows({ search: "lovelace an" })).toEqual([]);
    expect(await rows({ search: "an", filter: byLovelace })).toEqual([
      "ART2FULL",
    ]);
  });
});

describe("the rows of a search", () => {
  it.each([
    { dataset: ITEMS, keys: ["ART2FULL", "ART2FULLg4815"] },
    {
      dataset: ANNOTATIONS,
      keys: [
        "ANN2BAD2",
        "ANN2GRUPg4815",
        "ANN2IMAG",
        "ANN2INK2",
        "ANN2LINK",
        "ANN2NOTE",
        "ANN2TEXT",
        "ANN2UNDR",
      ],
    },
    { dataset: ATTACHMENTS, keys: ["PDF2LINK", "PDF2GRUPg4815", "PDF2LIVE"] },
  ])(
    "takes the row of a matched annotation on $dataset.id",
    async ({ dataset, keys }) => {
      expect(
        await rows({ search: "formatted" }, { dataset, database: annotated }),
      ).toEqual(keys);
    },
  );

  it.each([
    { dataset: ITEMS, keys: ["CHP2YEAR"] },
    { dataset: ANNOTATIONS, keys: [] },
    { dataset: ATTACHMENTS, keys: [] },
  ])(
    "takes the Item of a matched abstract on $dataset.id only",
    async ({ dataset, keys }) => {
      expect(
        await rows({ search: "wetland" }, { dataset, database: annotated }),
      ).toEqual(keys);
    },
  );

  it("gives no row for a match below an Item in the trash", async () => {
    const port = fixedPort(annotated, [
      { kind: "annotation", key: "ANN2GONE", libraryID: personal.libraryID },
      { kind: "item", key: "TRS2SHED", libraryID: personal.libraryID },
      { kind: "annotation", key: "ANN2UNDR", libraryID: personal.libraryID },
    ]);

    expect(
      await rows({ search: "excerpt" }, { database: annotated, port }),
    ).toEqual(["ART2FULL"]);
  });
});

describe("relevance", () => {
  const port = () =>
    fixedPort(annotated, [
      { kind: "item", key: "CNF2TEXT", libraryID: personal.libraryID },
      { kind: "annotation", key: "ANN2HGHT", libraryID: personal.libraryID },
      { kind: "item", key: "GRP2BK22", libraryID: group.libraryID },
      { kind: "item", key: "BK2MNTH2", libraryID: personal.libraryID },
      { kind: "item", key: "ART2FULL", libraryID: personal.libraryID },
    ]);

  it("puts the rows in the order of their first hit when the request gives no sort", async () => {
    expect(
      await rows({ search: "any" }, { database: annotated, port: port() }),
    ).toEqual(["CNF2TEXT", "ART2FULL", "GRP2BK22g4815", "BK2MNTH2"]);
  });

  it("reverses the order for relevance descending", async () => {
    expect(
      await rows(
        { search: "any", sort: [{ field: "relevance", direction: "desc" }] },
        { database: annotated, port: port() },
      ),
    ).toEqual(["BK2MNTH2", "GRP2BK22g4815", "ART2FULL", "CNF2TEXT"]);
  });

  it("keeps the order of relevance under a limit and a group", async () => {
    const { groups } = await result(
      {
        libraries: [personal, group],
        search: "any",
        fields: [],
        group: "itemType",
        limit: 1,
      },
      { database: annotated, port: port() },
    );

    expect(
      groups!.map(({ value, rows }) => [
        value,
        rows.map((row) => row.indexedKey),
      ]),
    ).toEqual([
      ["book", ["GRP2BK22g4815"]],
      ["conferencePaper", ["CNF2TEXT"]],
      ["journalArticle", ["ART2FULL"]],
    ]);
  });
});

describe("the bound of a search", () => {
  it.each([undefined, 1_000_000])(
    "gives each row of the bounded set with limit all and a budget of %s bytes",
    async (budgetBytes) => {
      const wide = await result(
        { libraries: [personal], search: "same", fields: [], limit: null },
        { budgetBytes },
      );
      const cut = await result(
        { libraries: [personal], search: "same", fields: [], limit: null },
        { budgetBytes, model: { window: 1 } },
      );

      expect(wide.rows!.map((row) => row.indexedKey)).toEqual([
        "TIE2AAAA",
        "TIE2BBBB",
      ]);
      expect(wide.search!.indexes).toEqual([
        { index: "items", state: READY, cut: false },
        { index: "units", state: READY, cut: false },
      ]);
      expect(cut.rows!.map((row) => row.indexedKey)).toEqual(["TIE2BBBB"]);
      expect(cut.search!.indexes).toEqual([
        { index: "items", state: READY, cut: true },
        { index: "units", state: READY, cut: false },
      ]);
    },
  );
});

describe("the state of the search indexes", () => {
  it("gives the terms and the indexes of the dataset", async () => {
    const { search } = await result(
      { libraries: [personal], search: 'exact "match" -lab', fields: [] },
      { dataset: ANNOTATIONS, database: annotated },
    );

    expect(search).toEqual({
      terms: [
        TERM("exact"),
        { text: "match", quoted: true, excluded: false },
        { text: "lab", quoted: false, excluded: true },
      ],
      conditions: [],
      filter: null,
      rest: 'exact "match" -lab',
      hints: [],
      indexes: [{ index: "units", state: READY, cut: false }],
    });
  });

  it("gives the rows of the units so far while the unit index builds", async () => {
    const itemID = (key: string) =>
      (
        annotated.sqlite
          .prepare("select itemID from items where key = ?")
          .get(key) as { itemID: number }
      ).itemID;
    const count = (sql: string, ...params: number[]) =>
      (annotated.sqlite.prepare(sql).get(...params) as { n: number }).n;
    const done = count(
      "select count(*) as n from items where itemID <= ?",
      itemID("ANN2NOTE"),
    );
    const total = count("select count(*) as n from items");
    const building = { _tag: "Building", done, total } as const;

    const answer = await result(
      { libraries: [personal, group], search: "formatted", fields: [] },
      {
        dataset: ANNOTATIONS,
        database: annotated,
        model: { states: { units: building } },
      },
    );

    expect(answer.rows!.map((row) => row.indexedKey)).toEqual([
      "ANN2NOTE",
      "ANN2UNDR",
    ]);
    expect(answer.search!.indexes).toEqual([
      { index: "units", state: building, cut: false },
    ]);
  });

  it("answers from the other index when one index is unavailable", async () => {
    const unavailable = {
      _tag: "Unavailable",
      reason: "search-tokenizer",
    } as const;

    const answer = await result(
      { libraries: [personal, group], search: "exact", fields: [] },
      { model: { states: { units: unavailable } } },
    );

    expect(answer.rows!.map((row) => row.indexedKey)).toEqual([
      "ART2FULL",
      "ART2FULLg4815",
    ]);
    expect(answer.search!.indexes).toEqual([
      { index: "items", state: READY, cut: false },
      { index: "units", state: unavailable, cut: false },
    ]);
  });

  it.each([
    { dataset: ITEMS, indexes: ["items", "units"] as const },
    { dataset: ATTACHMENTS, indexes: ["units"] as const },
  ])(
    "says that each index of $dataset.id is unavailable when no search port is provided",
    async ({ dataset, indexes }) => {
      const answer = await result(
        { libraries: [personal], search: "exact", fields: [] },
        { dataset, database: annotated, port: null },
      );

      expect(answer.rows).toEqual([]);
      expect(answer.search).toEqual({
        terms: [TERM("exact")],
        conditions: [],
        filter: null,
        rest: "exact",
        hints: [],
        indexes: indexes.map((index) => ({
          index,
          state: { _tag: "Unavailable", reason: "index" },
          cut: false,
        })),
      });
    },
  );
});
