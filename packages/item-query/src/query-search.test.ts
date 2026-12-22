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
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  SearchModelOptions,
  SearchUnit,
} from "./__fixtures__/search-model.ts";
import {
  readSearchUnits,
  searchModel,
  searchTokens,
} from "./__fixtures__/search-model.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type {
  ItemQueryRequest,
  QueryDataset,
  QueryResult,
  SearchHit,
  SearchIndexCoverage,
  SearchKind,
  SearchPort,
  SearchRequest,
} from "./index.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  collectQuery,
  ItemQuerySearch,
  ITEMS,
  SEARCH_KINDS,
} from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";
import type { Tuning } from "./tuning.ts";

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
  tuning?: Partial<Tuning>;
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
      tuning: setup.tuning,
      scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
    },
  );
}

async function failure(request: ItemQueryRequest, setup?: Setup) {
  const { exit, events } = await outcome(request, setup);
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
          { index: "items", state: READY, cut: false },
          { index: "units", state: READY, cut: false },
        ],
        next: null,
      }),
    findNext: () => Effect.succeed({ hits: [], indexes: [], next: null }),
    namedPapers: () => Effect.succeed(null),
  };
}

const READY = { _tag: "Ready", updating: false } as const;
const UPDATING = { _tag: "Ready", updating: true } as const;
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

  it("counts no hit of an annotation in the trash or below an attachment in the trash", async () => {
    const { rows } = await result(
      {
        libraries: [personal],
        search: "formatted",
        fields: ["matchCount", "matches"],
      },
      { database: annotated },
    );

    expect(
      rows!.map(({ indexedKey, values }) => [
        indexedKey,
        values.matchCount,
        (values.matches as readonly { readonly key: string }[]).map(
          ({ key }) => key,
        ),
      ]),
    ).toEqual([["ART2FULL", 7, ["ANN2BAD2", "ANN2IMAG", "ANN2INK2"]]]);
  });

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

      expect(wide.rows!.map((row) => row.indexedKey)).toEqual([
        "TIE2AAAA",
        "TIE2BBBB",
      ]);
      expect(wide.search!.indexes).toEqual([
        { index: "items", state: READY, cut: false },
        { index: "units", state: READY, cut: false },
      ]);
    },
  );
});

describe("the read below the window of a search", () => {
  const JOURNAL = [
    "ART2FULLg4815",
    "TIE2CCCC",
    "TIE2AAAA",
    "TIE2BBBB",
    "ART2FULL",
  ];

  const journal = (request: Partial<ItemQueryRequest>, setup: Setup = {}) =>
    result(
      {
        libraries: [personal, group],
        search: "journal",
        fields: [],
        limit: 10,
        ...request,
      },
      { database: annotated, model: { window: 2 }, ...setup },
    );

  const indexes = (items: boolean) => [
    { index: "items", state: READY, cut: items },
    { index: "units", state: READY, cut: false },
  ];

  it("reads the matches below the window in turns while the rows do not pass the limit, puts the new rows after the ranked rows, and says no cut when it has read each match", async () => {
    const answer = await journal({});

    expect({
      rows: answer.rows!.map((row) => row.indexedKey),
      indexes: answer.search!.indexes,
    }).toEqual({ rows: JOURNAL, indexes: indexes(false) });
  });

  it("keeps the hits of each new row that the filter takes", async () => {
    const answer = await journal({
      filter: 'library == "personal"',
      fields: ["matchCount"],
    });

    expect(
      answer.rows!.map((row) => [row.indexedKey, row.values.matchCount]),
    ).toEqual(JOURNAL.slice(1).map((key) => [key, 1]));
  });

  it("ends the read at the cap of turns, and says that the index cut its answer", async () => {
    const answer = await journal(
      {},
      {
        database: annotated,
        model: { window: 2 },
        tuning: { searchReadsBelow: 1 },
      },
    );

    expect({
      rows: answer.rows!.map((row) => row.indexedKey),
      indexes: answer.search!.indexes,
    }).toEqual({ rows: JOURNAL.slice(0, 4), indexes: indexes(true) });
  });

  it("reads below the window until the rows fill the limit", async () => {
    const answer = await journal({ limit: 3 });

    expect({
      rows: answer.rows!.map((row) => row.indexedKey),
      truncated: answer.truncated,
      indexes: answer.search!.indexes,
    }).toEqual({
      rows: JOURNAL.slice(0, 3),
      truncated: true,
      indexes: indexes(true),
    });
  });

  it("says that an index updates when a read below the window says that it updates", async () => {
    const model = searchModel(annotated.sqlite, { window: 2 });
    const answer = await journal(
      {},
      {
        port: {
          ...model,
          findNext: (request, cursor) =>
            Effect.map(model.findNext(request, cursor), (found) => ({
              ...found,
              indexes: found.indexes.map((coverage) => ({
                ...coverage,
                state: UPDATING,
              })),
            })),
        },
      },
    );

    expect(answer.search!.indexes).toEqual([
      { index: "items", state: UPDATING, cut: false },
      { index: "units", state: READY, cut: false },
    ]);
  });

  it("gives a known row the hits of a later turn, and keeps its rank", async () => {
    const answer = await result(
      {
        libraries: [personal, group],
        search: "exact",
        fields: ["matchCount"],
        limit: 10,
      },
      { database: annotated, model: { window: 1 } },
    );

    expect({
      rows: answer.rows!.map((row) => [row.indexedKey, row.values.matchCount]),
      indexes: answer.search!.indexes,
    }).toEqual({
      rows: [
        ["ART2FULLg4815", 1],
        ["ART2FULL", 2],
      ],
      indexes: indexes(false),
    });
  });

  it.each([undefined, 1_000_000])(
    "keeps the window with limit all and a budget of %s bytes, and says that the index cut its answer",
    async (budgetBytes) => {
      const answer = await journal({ limit: null }, { budgetBytes });

      expect({
        rows: answer.rows!.map((row) => row.indexedKey),
        indexes: answer.search!.indexes,
      }).toEqual({ rows: JOURNAL.slice(0, 2), indexes: indexes(true) });
    },
  );
});

describe("the filter of a search", () => {
  it.each([
    {
      dataset: ITEMS,
      search: "formatted",
      filter: 'tags.contains("to-read")',
      reads: ["candidate-set", "candidate-set"],
    },
    {
      dataset: ANNOTATIONS,
      search: "formatted",
      filter: 'type == "highlight" || type == "underline"',
      reads: [],
    },
  ])(
    "counts no rows for the filter $filter with a search, reads its papers one time for each Library when it names them, and tests it on the rows of the search",
    async ({ dataset, search, filter, reads }) => {
      const libraries = [personal, group];
      const searched = await outcome(
        { libraries, search, filter, fields: [] },
        { dataset, database: annotated },
      );
      const filtered = await outcome(
        { libraries, filter, fields: [], limit: null },
        { dataset, database: annotated },
      );
      const keys = (run: typeof searched) =>
        Exit.isSuccess(run.exit)
          ? run.exit.value.rows!.map((row) => row.indexedKey)
          : String(run.exit.cause);
      const searchedKeys = keys(searched);
      const candidateReads = (run: typeof searched) =>
        run.events.flatMap((event) =>
          event.type === "statement" &&
          /row-count|candidate/.test(event.statement.reader)
            ? [event.statement.reader]
            : [],
        );

      expect(candidateReads(filtered).length).toBeGreaterThan(0);
      expect({
        reads: candidateReads(searched),
        some: searchedKeys.length > 0,
        filtered: Array.isArray(searchedKeys)
          ? searchedKeys.every((key) => keys(filtered).includes(key))
          : searchedKeys,
      }).toEqual({ reads, some: true, filtered: true });
    },
  );
});

describe("the small set of papers of a search", () => {
  const setOf = async (
    search: string,
    {
      request = {},
      ...setup
    }: Setup & { request?: Partial<ItemQueryRequest> } = {},
  ) => {
    const model = searchModel(annotated.sqlite, setup.model);
    const asked: SearchRequest[] = [];
    await result(
      { libraries: [personal, group], search, fields: [], ...request },
      {
        ...setup,
        database: annotated,
        port: {
          ...model,
          find: (request) => {
            asked.push(request);
            return model.find(request);
          },
        },
      },
    );
    const keys = annotated.sqlite.prepare(
      "select key from items where itemID = ?",
    );
    return (
      asked[0]!.within
        ?.map((itemID) => (keys.get(itemID) as { key: string }).key)
        .toSorted() ?? null
    );
  };

  it.each<
    [
      string,
      readonly string[],
      (Setup & { request?: Partial<ItemQueryRequest> })?,
    ]
  >([
    ["journal collection:Thesis", ["ART2FULL", "CHP2YEAR", "TRS2SHED"]],
    ["journal author:hopper", ["BK2MNTH2", "CHP2YEAR"]],
    [
      "journal author:hopper OR author:same",
      ["BK2MNTH2", "CHP2YEAR", "TIE2AAAA", "TIE2BBBB"],
    ],
    ["journal collection:Thesis author:hopper", ["CHP2YEAR"]],
    ["journal author:nobody", []],
    ["journal tag:attachment-method", ["ART2FULL"]],
    [
      "formatted collection:Thesis",
      ["ART2FULL", "CHP2YEAR", "TRS2SHED"],
      { dataset: ANNOTATIONS },
    ],
    ["formatted tag:attachment-method", ["ART2FULL"], { dataset: ATTACHMENTS }],
  ])("is the papers that %s names", async (search, papers, setup) => {
    expect(await setOf(search, setup)).toEqual(papers);
  });

  it.each<[string, string, (Setup & { request?: Partial<ItemQueryRequest> })?]>(
    [
      ["no condition", "journal"],
      ["a condition that names no papers", "journal year:2024"],
      ["an excluded condition", "journal -tag:to-read"],
      [
        "a condition or another that names no papers",
        "journal",
        {
          request: { filter: 'tags.contains("to-read") || date.year == 2024' },
        },
      ],
      [
        "a tag of Annotations",
        "formatted tag:method",
        { dataset: ANNOTATIONS },
      ],
      [
        "more papers than the limit in all the Libraries together",
        "journal tag:to-read",
        { tuning: { searchSetPapers: 3 } },
      ],
      [
        "an author while the item index builds",
        "journal author:hopper",
        {
          model: { states: { items: { _tag: "Building", done: 1, total: 9 } } },
        },
      ],
      [
        "an author while the item index updates",
        "journal author:hopper",
        { model: { states: { items: UPDATING } } },
      ],
    ],
  )("is none for %s", async (_, search, setup) => {
    expect(await setOf(search, setup)).toBeNull();
  });
});

describe("the state of the search indexes", () => {
  it("gives the terms and the indexes of the dataset", async () => {
    const { search } = await result(
      { libraries: [personal], search: 'exact "match" -lab', fields: [] },
      { dataset: ANNOTATIONS, database: annotated },
    );

    expect(search).toEqual({
      terms: [
        [TERM("exact")],
        [{ text: "match", quoted: true, excluded: false }],
        [{ text: "lab", quoted: false, excluded: true }],
      ],
      conditions: [],
      filter: null,
      rest: 'exact "match" -lab',
      hints: [],
      indexes: [{ index: "units", state: READY, cut: false }],
      found: { annotation: { count: 1, atLeast: false } },
    });
  });

  it("gives the rows of the units so far and no count while the unit index builds", async () => {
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
    expect(answer.search).toMatchObject({
      indexes: [{ index: "units", state: building, cut: false }],
    });
    expect(answer.search!.found).toEqual({});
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
    expect(answer.search!.found).toEqual({
      item: { count: 2, atLeast: false },
    });
  });

  it.each([
    {
      dataset: ITEMS,
      indexes: ["items", "units"] as const,
      found: {},
    },
    {
      dataset: ATTACHMENTS,
      indexes: ["units"] as const,
      found: {},
    },
  ])(
    "says that each index of $dataset.id is unavailable when no search port is provided",
    async ({ dataset, indexes, found }) => {
      const answer = await result(
        { libraries: [personal], search: "exact", fields: [] },
        { dataset, database: annotated, port: null },
      );

      expect(answer.rows).toEqual([]);
      expect(answer.search).toEqual({
        terms: [[TERM("exact")]],
        conditions: [],
        filter: null,
        rest: "exact",
        hints: [],
        indexes: indexes.map((index) => ({
          index,
          state: { _tag: "Unavailable", reason: "index" },
          cut: false,
        })),
        found,
      });
    },
  );
});

describe("the kinds of a search", () => {
  const WORDS = ["excerpt", "exact", "wetland"];
  const SEARCH = WORDS.join(" OR ");
  const ALL: readonly SearchKind[] = SEARCH_KINDS;

  function scenarioMatches(
    kinds: readonly SearchKind[],
    keeps: (paper: SearchUnit) => boolean = () => true,
  ) {
    const units = readSearchUnits(annotated.sqlite);
    const trashed = new Set(
      (
        annotated.sqlite.prepare("select itemID from deletedItems").all() as {
          itemID: number;
        }[]
      ).map(({ itemID }) => itemID),
    );
    const papers = new Map(
      units
        .filter(
          (unit) =>
            unit.kind === "item" && !trashed.has(unit.itemID) && keeps(unit),
        )
        .map((paper) => [paper.itemID, paper]),
    );
    const matched = units.filter(
      (unit) =>
        kinds.includes(unit.kind) &&
        papers.has(unit.parentItemID) &&
        [unit.itemID, unit.attachmentID].every(
          (itemID) => itemID === null || !trashed.has(itemID),
        ) &&
        unit.fields.some((field) =>
          searchTokens(field.text).some((token) => WORDS.includes(token)),
        ),
    );
    const indexedKey = (itemID: number) => {
      const { key, libraryID } = papers.get(itemID)!;
      const { groupID } = [personal, group].find(
        (library) => library.libraryID === libraryID,
      )!;
      return formatIndexedKey(key, groupID);
    };
    return {
      matchCounts: Object.fromEntries(
        Map.groupBy(matched, (unit) => indexedKey(unit.parentItemID))
          .entries()
          .map(([key, units]) => [key, units.length]),
      ),
      found: Object.fromEntries(
        kinds.map((kind) => [
          kind,
          {
            count: matched.filter((unit) => unit.kind === kind).length,
            atLeast: false,
          },
        ]),
      ),
    };
  }

  async function searched(request: Partial<ItemQueryRequest>) {
    const answer = await result(
      {
        libraries: [personal, group],
        search: SEARCH,
        fields: ["matchCount", "matches"],
        limit: null,
        ...request,
      },
      { database: annotated },
    );
    return {
      matchCounts: Object.fromEntries(
        answer.rows!.map(({ indexedKey, values }) => [
          indexedKey,
          values.matchCount,
        ]),
      ),
      found: answer.search!.found,
      shownKinds: [
        ...new Set(
          answer.rows!.flatMap(({ values }) =>
            (values.matches as readonly { readonly kind: SearchKind }[]).map(
              ({ kind }) => kind,
            ),
          ),
        ),
      ],
    };
  }

  it.each<{
    readonly searchKinds: readonly SearchKind[] | undefined;
    readonly kinds: readonly SearchKind[];
  }>([
    { searchKinds: undefined, kinds: ALL },
    { searchKinds: ["item"], kinds: ["item"] },
    { searchKinds: ["annotation"], kinds: ["annotation"] },
    { searchKinds: ["abstract"], kinds: ["abstract"] },
    { searchKinds: ["abstract", "item"], kinds: ["item", "abstract"] },
    { searchKinds: ["note"], kinds: ["note"] },
    { searchKinds: ["abstract", "note", "annotation", "item"], kinds: ALL },
  ])(
    "gives the rows, the matches and the number of matches of each kind of the search with searchKinds $searchKinds",
    async ({ searchKinds, kinds }) => {
      const answer = await searched(
        searchKinds === undefined ? {} : { searchKinds },
      );

      expect({
        ...answer,
        shownKinds: answer.shownKinds.filter((kind) => !kinds.includes(kind)),
      }).toEqual({ ...scenarioMatches(kinds), shownKinds: [] });
    },
  );

  it.each([
    {
      keeps: "the filter",
      request: { filter: 'library == "personal"' },
      paper: (paper: SearchUnit) => paper.libraryID === personal.libraryID,
    },
    {
      keeps: "a condition of the search",
      request: { search: `(${SEARCH}) year:2020` },
      paper: (paper: SearchUnit) =>
        paper.fields.some(
          ({ field, text }) => field === "year" && text === "2020",
        ),
    },
  ])(
    "counts the matches on the rows that $keeps keeps",
    async ({ request, paper }) => {
      expect(
        await searched({ ...request, searchKinds: ["abstract", "annotation"] }),
      ).toMatchObject(scenarioMatches(["annotation", "abstract"], paper));
    },
  );

  it("gives no number of matches for a search with no word", async () => {
    const answer = await result(
      { libraries: [personal, group], search: "tag:TO-READ", fields: [] },
      { database: annotated },
    );

    expect(answer.search).not.toHaveProperty("found");
  });

  it("counts the matches of each row that the search found, also of the rows past the limit", async () => {
    const answer = await result(
      { libraries: [personal, group], search: SEARCH, fields: [], limit: 1 },
      { database: annotated },
    );

    expect({
      returnedCount: answer.returnedCount,
      truncated: answer.truncated,
      found: answer.search!.found,
    }).toEqual({
      returnedCount: 1,
      truncated: true,
      found: scenarioMatches(ALL).found,
    });
  });

  it("counts the matches of the windows that the search read, and the index of their kind says cut", async () => {
    const answer = await result(
      { libraries: [personal, group], search: "journal", fields: [], limit: 3 },
      { database: annotated, model: { window: 2 } },
    );

    expect(answer.search).toMatchObject({
      found: {
        item: { count: 4, atLeast: true },
        annotation: { count: 0, atLeast: false },
        abstract: { count: 0, atLeast: false },
      },
      indexes: [
        { index: "items", cut: true },
        { index: "units", cut: false },
      ],
    });
  });

  it("counts the matches that a later window gives a known row", async () => {
    const answer = await result(
      {
        libraries: [personal, group],
        search: "exact",
        fields: ["matchCount"],
        limit: 10,
      },
      { database: annotated, model: { window: 1 } },
    );

    expect({
      matchCount: answer.rows!.reduce(
        (sum, row) => sum + (row.values.matchCount as number),
        0,
      ),
      found: answer.search!.found,
    }).toEqual({
      matchCount: 3,
      found: {
        item: { count: 2, atLeast: false },
        annotation: { count: 1, atLeast: false },
        note: { count: 0, atLeast: false },
        abstract: { count: 0, atLeast: false },
      },
    });
  });

  it.each([
    {
      searchKinds: undefined,
      papers: ["ART2FULL", "ART2FULLg4815"],
      found: { annotation: { count: 9, atLeast: false } },
    },
    {
      searchKinds: ["item", "annotation"],
      papers: ["ART2FULL", "ART2FULLg4815"],
      found: { annotation: { count: 9, atLeast: false } },
    },
    { searchKinds: ["abstract"], papers: [], found: {} },
  ] as const)(
    "reads the annotations alone for a color, with searchKinds $searchKinds",
    async ({ searchKinds, papers, found }) => {
      const answer = await result(
        {
          libraries: [personal, group],
          search: "exact OR excerpt color:yellow",
          fields: [],
          ...(searchKinds && { searchKinds }),
        },
        { database: annotated },
      );

      expect({
        papers: answer.rows!.map((row) => row.indexedKey),
        found: answer.search!.found,
      }).toEqual({ papers, found });
    },
  );

  it.each([
    { searchKinds: undefined, asked: SEARCH_KINDS },
    { searchKinds: ["item"], asked: ["item"] },
    {
      searchKinds: ["abstract", "annotation"],
      asked: ["annotation", "abstract"],
    },
  ] as const)(
    "asks the search port for the units of the kinds $asked with searchKinds $searchKinds",
    async ({ searchKinds, asked }) => {
      const model = searchModel(annotated.sqlite);
      const kinds: (readonly SearchKind[])[] = [];

      await result(
        {
          libraries: [personal, group],
          search: SEARCH,
          fields: [],
          ...(searchKinds && { searchKinds }),
        },
        {
          database: annotated,
          port: {
            ...model,
            find: (request) => {
              kinds.push(request.kinds);
              return model.find(request);
            },
          },
        },
      );

      expect(kinds).toEqual([asked]);
    },
  );

  it.each([ANNOTATIONS, ATTACHMENTS])(
    "gives the same answer on $id with searchKinds annotation as with no searchKinds",
    async (dataset) => {
      const request = {
        libraries: [personal, group],
        search: "formatted",
        fields: ["matchCount"],
      };
      const all = await result(request, { dataset, database: annotated });
      const annotations = await result(
        { ...request, searchKinds: ["annotation"] },
        { dataset, database: annotated },
      );

      expect(all.search!.found).toEqual({
        annotation: {
          count: all.rows!.reduce(
            (sum, row) => sum + (row.values.matchCount as number),
            0,
          ),
          atLeast: false,
        },
      });
      expect(annotations).toEqual(all);
    },
  );

  it.each<{
    readonly state: string;
    readonly coverage: Partial<SearchIndexCoverage> & Record<string, unknown>;
  }>([
    {
      state: "read only the first words of a long phrase",
      coverage: { cut: true, longPhrase: true },
    },
    {
      state: "read only the first terms of the search",
      coverage: { cut: true, droppedTerms: true },
    },
    {
      state: "is Ready and updating",
      coverage: { state: { _tag: "Ready", updating: true } },
    },
    {
      state: "says what this engine does not know",
      coverage: { later: true },
    },
  ])(
    "gives no count of a kind whose index $state",
    async ({ coverage: changed }) => {
      const model = searchModel(annotated.sqlite);
      const request = {
        libraries: [personal, group],
        search: SEARCH,
        fields: [],
      };
      const all = await result(request, { database: annotated });
      const answer = await result(request, {
        database: annotated,
        port: {
          ...model,
          find: (asked) =>
            Effect.map(model.find(asked), (found) => ({
              ...found,
              indexes: found.indexes.map((coverage) =>
                coverage.index === "units"
                  ? { ...coverage, ...changed }
                  : coverage,
              ),
            })),
        },
      });

      expect(answer.search!.found).toEqual({ item: all.search!.found!.item });
    },
  );

  it.each([
    {
      fault: "an empty list",
      dataset: ITEMS,
      request: { search: "exact", searchKinds: [] },
      location: { argument: "searchKinds" },
    },
    {
      fault: "a kind that Annotations does not search",
      dataset: ANNOTATIONS,
      request: { search: "exact", searchKinds: ["annotation", "abstract"] },
      location: { argument: "searchKinds", index: 1, path: "searchKinds[1]" },
    },
    {
      fault: "a kind that Attachments does not search",
      dataset: ATTACHMENTS,
      request: { search: "exact", searchKinds: ["item"] },
      location: { argument: "searchKinds", index: 0, path: "searchKinds[0]" },
    },
    {
      fault: "a request with no search",
      dataset: ITEMS,
      request: { searchKinds: ["item"] },
      location: { argument: "searchKinds" },
    },
    {
      fault: "a search with only conditions",
      dataset: ITEMS,
      request: { search: "tag:TO-READ", searchKinds: ["annotation"] },
      location: { argument: "searchKinds" },
    },
  ] as const)(
    "fails searchKinds with $fault before it reads the database",
    async ({ dataset, request, location }) => {
      const error = await failure(
        { libraries: [personal], ...request },
        { dataset },
      );

      expect(error).toMatchObject({
        _tag: "ItemQueryError",
        code: "invalid-search",
        location,
      });
    },
  );
});
