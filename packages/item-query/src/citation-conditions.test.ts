import { Effect, Exit } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { CitationsModel } from "./__fixtures__/citations-model.ts";
import { searchModel } from "./__fixtures__/search-model.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type {
  ItemQueryRequest,
  QueryDataset,
  QueryResult,
  SearchPort,
} from "./index.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  collectQuery,
  ItemQuerySearch,
  ITEMS,
} from "./index.ts";
import { LITERAL_BYTES } from "./literal-limit.ts";
import { ItemQueryScheduler } from "./scheduler.ts";
import type { Tuning } from "./tuning.ts";

const { personal, group } = SCENARIO_LIBRARIES;

const CITATION_KEYS = [
  ["BK2MNTH2", personal, "marsh2014Rivers"],
  ["TIE2AAAA", personal, "same2020"],
  ["GRP2BK22", group, "same2020"],
  ["TRS2SHED", personal, "trashed2020"],
] as const;

const CITED = "BK2MNTH2";
const COPIES = ["TIE2AAAA", "TIE2BBBB", "ART2FULLg4815"];

const MODEL: CitationsModel = {
  cites: [
    ["ART2FULL", CITED],
    ["CNF2TEXT", CITED],
    ["TIE2AAAA", CITED],
    ["CNF2TEXT", "UNI2CDE2"],
    ["TIE2AAAA", "GRP2BK22g4815"],
  ],
  copies: [COPIES],
  unread: { RPT2NDTE: "no-pdf", ALS2CNFL: "no-text", BK2MNTH2: "no-pdf" },
};

let database: ScenarioDatabase<NodeDatabaseClient>;

beforeAll(() => {
  database = openScenarioDatabase(connectClient, { annotations: true });
  const { sqlite } = database;
  const field = sqlite
    .prepare(
      "select fieldID from fieldsCombined where fieldName = 'citationKey'",
    )
    .get() as { fieldID: number };
  for (const [key, { libraryID }, value] of CITATION_KEYS) {
    sqlite
      .prepare("insert or ignore into itemDataValues (value) values (?)")
      .run(value);
    sqlite
      .prepare(
        `insert into itemData (itemID, fieldID, valueID) values (
          (select itemID from items where key = ? and libraryID = ?), ?,
          (select valueID from itemDataValues where value = ?))`,
      )
      .run(key, libraryID, field.fieldID, value);
  }
});

afterAll(() => {
  database.close();
});

interface Setup {
  readonly dataset?: QueryDataset;
  readonly citations?: CitationsModel | null;
  readonly port?: SearchPort | null;
  readonly tuning?: Partial<Tuning>;
}

type Request = Partial<ItemQueryRequest>;

async function outcome(
  request: Request,
  {
    dataset = ITEMS,
    citations = MODEL,
    port = searchModel(database.sqlite, citations ? { citations } : {}),
    tuning,
  }: Setup = {},
) {
  const { exit, events } = await runEffect(
    collectQuery(dataset, {
      libraries: [personal, group],
      fields: [],
      ...request,
    }).pipe(Effect.provideService(ItemQuerySearch, port)),
    {
      client: database.db,
      scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
      tuning,
    },
  );
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return { result: exit.value, events };
}

const rowsOf = ({ rows }: QueryResult) =>
  rows!.map(({ indexedKey }) => indexedKey);

const found = async (search: string, setup?: Setup) =>
  rowsOf((await outcome({ search }, setup)).result).toSorted();

const PAPER_COUNT = 12;

describe("the paper that a value names", () => {
  it.each([
    ["cites:marsh2014Rivers", 3],
    ["cites:MARSH2014rivers", 3],
    ["cites:BK2MNTH2", 3],
    ["cites:bk2mnth2", 3],
    ["cites:marsh2014", 0],
    ["citedby:tie2bbbb", 2],
    ["citedby:art2fullG4815", 2],
    ["citedby:ART2FULLg1", 0],
    ["cites:grp2bk22", 1],
  ])(
    "is the one with the whole citation key or Zotero key, in any letter case: %s",
    async (search, count) => {
      const { result } = await outcome({ search });
      expect(rowsOf(result)).toHaveLength(count);
      expect(result.search!.conditions[0]![0].unknown ?? false).toBe(
        count === 0,
      );
    },
  );

  it("is each paper that has the citation key, and none in the trash", async () => {
    const both: CitationsModel = {
      cites: [
        ["ART2FULL", "TIE2AAAA"],
        ["CNF2TEXT", "GRP2BK22g4815"],
      ],
    };
    expect(await found("cites:same2020", { citations: both })).toEqual([
      "ART2FULL",
      "CNF2TEXT",
    ]);
    const { result } = await outcome({ search: "cites:trashed2020" });
    expect(result.search!.conditions).toEqual([
      [
        {
          key: "cites",
          value: "trashed2020",
          excluded: false,
          unknown: true,
        },
      ],
    ]);
  });
});

describe("a condition on citations", () => {
  it.each([
    ["cites:marsh2014Rivers", ["ART2FULL", "CNF2TEXT", "TIE2AAAA"]],
    ["citedby:CNF2TEXT", ["BK2MNTH2", "UNI2CDE2"]],
    ["citedby:CNF2TEXT cites:BK2MNTH2", []],
    ["citedby:CNF2TEXT citedby:TIE2AAAA", ["BK2MNTH2"]],
    [
      "citedby:CNF2TEXT OR citedby:TIE2AAAA",
      ["BK2MNTH2", "GRP2BK22g4815", "UNI2CDE2"],
    ],
    ["cites:marsh2014Rivers -cites:UNI2CDE2", ["ART2FULL", "TIE2AAAA"]],
    ["cites:marsh2014Rivers type:journalArticle", ["ART2FULL", "TIE2AAAA"]],
    ["cites:nobody2020", []],
  ])("holds with the conditions beside it: %s", async (search, expected) => {
    expect(await found(search)).toEqual(expected);
  });

  it("removes only the papers that it finds when it is excluded, and each item of them", async () => {
    const { result } = await outcome({ search: "-cites:marsh2014Rivers" });
    expect(rowsOf(result)).toHaveLength(PAPER_COUNT - 2 - COPIES.length);
    const none = await outcome({ search: "-cites:nobody2020" });
    expect(rowsOf(none.result)).toHaveLength(PAPER_COUNT);
  });

  it("is on the paper of an annotation and of a file, where each row stays", async () => {
    const search = "cites:marsh2014Rivers";
    const papersOf = async (dataset: QueryDataset) => {
      const { result } = await outcome(
        { search, fields: ["item.indexedKey"], limit: null },
        { dataset },
      );
      expect(result.warnings).toEqual([]);
      return new Set(
        result.rows!.map(({ values }) => values["item.indexedKey"]),
      );
    };
    expect(await papersOf(ANNOTATIONS)).toEqual(
      new Set(["ART2FULL", "ART2FULLg4815"]),
    );
    const ofFiles = await papersOf(ATTACHMENTS);
    expect(ofFiles).toContain("ART2FULL");
    expect(ofFiles).toContain("ART2FULLg4815");
  });

  it("reads only the papers that it finds, on each dataset", async () => {
    for (const dataset of [ITEMS, ATTACHMENTS, ANNOTATIONS]) {
      const { events } = await outcome(
        { search: "cites:marsh2014Rivers" },
        { dataset },
      );
      const readers = events.flatMap((event) =>
        event.type === "statement" ? [event.statement.reader] : [],
      );
      expect(readers.filter((reader) => reader.endsWith("scan-page"))).toEqual(
        [],
      );
    }
  });

  it("takes more papers than one list of a filter holds", async () => {
    const others = Array.from({ length: 1000 }, (_, index) =>
      formatIndexedKey(`ZZZZ${2000 + index}`, 4815),
    );
    expect(others.join("").length).toBeGreaterThan(LITERAL_BYTES);
    const citations: CitationsModel = {
      cites: [...others, "CNF2TEXT"].map((key) => [key, CITED] as const),
    };
    expect(await found("cites:marsh2014Rivers", { citations })).toEqual([
      "CNF2TEXT",
    ]);
  });
});

describe("a paper that the library has more than once", () => {
  it("is one row: the first of its items that meets each condition", async () => {
    const copiesIn = (rows: readonly string[]) =>
      rows.filter((key) => COPIES.includes(key));
    expect(copiesIn(await found("cites:marsh2014Rivers"))).toEqual([
      "TIE2AAAA",
    ]);
    const { result } = await outcome({
      search: "cites:marsh2014Rivers",
      filter: 'indexedKey != "TIE2AAAA"',
    });
    expect(copiesIn(rowsOf(result))).toEqual(["TIE2BBBB"]);
    expect(rowsOf(result)).toHaveLength(3);
    const inGroup = await outcome({
      search: "cites:marsh2014Rivers",
      filter: 'library != "personal"',
    });
    expect(rowsOf(inGroup.result)).toEqual(["ART2FULLg4815"]);
  });

  it("counts once in the count, the groups and the pages, also when the scan is forced and for the newest rows", async () => {
    const request: Request = {
      search: "cites:marsh2014Rivers",
      sort: [{ field: "dateModified", direction: "desc" }],
      countMode: "at-least",
      limit: 3,
    };
    const { result } = await outcome(request);
    const forced = await outcome(request, { tuning: { forceScan: true } });
    expect(rowsOf(result)).toHaveLength(3);
    expect(result.truncated).toBe(false);
    expect(forced.result.rows).toEqual(result.rows);
    const grouped = await outcome({
      search: "cites:marsh2014Rivers",
      group: "itemType",
    });
    expect(
      grouped.result.groups!.map(({ value, count }) => [value, count]),
    ).toEqual(
      expect.arrayContaining([
        ["conferencePaper", 1],
        ["journalArticle", 2],
      ]),
    );
  });

  it("keeps the item of the full scan when the newest papers are asked, also when another of its items is newer", async () => {
    const request: Request = {
      search: "cites:marsh2014Rivers",
      sort: [{ field: "dateModified", direction: "desc" }],
      countMode: "at-least",
      limit: 2,
    };
    const { result } = await outcome(request, {
      tuning: { hydrateChunkSize: 1 },
    });
    const forced = await outcome(request, { tuning: { forceScan: true } });
    expect(rowsOf(result)).toEqual(["ART2FULL", "TIE2AAAA"]);
    expect(rowsOf(forced.result)).toEqual(rowsOf(result));
  });

  it("is each of its items in a search with no condition that finds papers by citations", async () => {
    const all = await found("type:journalArticle");
    expect(COPIES.every((key) => all.includes(key))).toBe(true);
    const others = await found("-citedby:CNF2TEXT type:journalArticle");
    expect(COPIES.every((key) => others.includes(key))).toBe(true);
  });
});

describe("the answer about citations", () => {
  it("has the state of the citations and the titles of the papers of the value", async () => {
    const updating = { _tag: "Ready", updating: true } as const;
    const { result } = await outcome(
      { search: "cites:marsh2014Rivers" },
      { citations: { ...MODEL, state: updating } },
    );
    expect(result.search!.indexes).toEqual([
      { index: "citations", state: updating, cut: false },
    ]);
    const [[condition]] = result.search!.conditions as [[object]];
    expect(condition).toEqual({
      key: "cites",
      value: "marsh2014Rivers",
      excluded: false,
      titles: [expect.any(String)],
    });
  });

  it("tells of the PDFs that are not read when only one condition depends on them", async () => {
    const model = searchModel(database.sqlite, { citations: MODEL });
    const unread = { _tag: "Ready", updating: false, unreadPdfs: 12 } as const;
    const port: SearchPort = {
      ...model,
      citations: (request) =>
        Effect.map(model.citations(request), (found) =>
          request.direction === "citing" ? { ...found, state: unread } : found,
        ),
    };
    const { result } = await outcome(
      { search: "citedby:same2020 cites:marsh2014Rivers" },
      { port },
    );
    expect(result.search!.indexes).toEqual([
      { index: "citations", state: unread, cut: false },
    ]);
  });

  it("names the papers of each condition with no -, in the order of the search", async () => {
    const terms = async (search: string) =>
      (await outcome({ search })).result.citationTerms;
    const rivers = {
      key: "cites",
      papers: [CITED],
      name: expect.any(String) as string,
    };
    const same = { ...rivers, papers: ["TIE2AAAA", "GRP2BK22g4815"] };
    expect(
      await terms(
        "citedby:same2020 sampling cites:marsh2014Rivers -cites:UNI2CDE2 cites:nobody2020",
      ),
    ).toEqual([[{ ...same, key: "citedby" }], [rivers]]);
    expect(await terms("cites:same2020 OR cites:marsh2014Rivers")).toEqual([
      [same, rivers],
    ]);
    expect(await terms("-cites:marsh2014Rivers sampling")).toBeUndefined();
  });

  it("adds the state to that of the indexes that the words read", async () => {
    const { result } = await outcome({ search: "sampling cites:BK2MNTH2" });
    expect(result.search!.indexes.map(({ index }) => index)).toEqual([
      "items",
      "units",
      "citations",
    ]);
  });

  it("says why a paper gives no paper that it cites, only when none of the papers of the value can", async () => {
    const unread = async (search: string) =>
      (await outcome({ search })).result.search!.conditions[0]![0].unread;
    expect(await unread("citedby:RPT2NDTE")).toBe("no-pdf");
    expect(await unread("citedby:ALS2CNFL")).toBe("no-text");
    expect(await unread("citedby:CNF2TEXT")).toBeUndefined();
    expect(await unread("cites:RPT2NDTE")).toBeUndefined();
  });

  it.each([
    { source: "that keeps no text of PDFs", setup: { citations: null } },
    { source: "with no search", setup: { port: null } },
  ])("says that a source $source cannot tell", async ({ setup }) => {
    const { result } = await outcome({ search: "cites:BK2MNTH2" }, setup);
    expect(rowsOf(result)).toHaveLength(0);
    expect(result.search!.indexes).toEqual([
      {
        index: "citations",
        state: { _tag: "Unavailable", reason: "pdf-text" },
        cut: false,
      },
    ]);
  });
});

describe("the count of the papers that cite a paper", () => {
  const FIELD = "citingPaperCount";
  const valuesOf = ({ rows }: QueryResult) =>
    rows!.map(({ indexedKey, values }) => [indexedKey, values[FIELD]]);
  const cites: CitationsModel["cites"] = [
    ["ART2FULL", CITED],
    ["CNF2TEXT", CITED],
    ["RPT2NDTE", CITED],
    ["ART2FULL", "GRP2BK22g4815"],
    ["CNF2TEXT", COPIES[1]!],
    ["RPT2NDTE", COPIES[1]!],
  ];
  const citations: CitationsModel = { cites, copies: [COPIES] };
  const sorted = (direction: "asc" | "desc", limit: number | null = null) =>
    outcome(
      { fields: [FIELD], sort: [{ field: FIELD, direction }], limit },
      { citations },
    );

  it.each([
    [
      "desc",
      [
        [CITED, 3],
        ["ART2FULLg4815", 2],
        ["TIE2AAAA", 2],
        ["TIE2BBBB", 2],
        ["GRP2BK22g4815", 1],
      ],
    ],
    [
      "asc",
      [
        ["GRP2BK22g4815", 1],
        ["ART2FULLg4815", 2],
        ["TIE2AAAA", 2],
        ["TIE2BBBB", 2],
        [CITED, 3],
      ],
    ],
  ] as const)(
    "orders the whole list before the limit, with the papers that none cites last: %s",
    async (direction, cited) => {
      const every = valuesOf((await sorted(direction)).result);
      expect(every.slice(0, cited.length)).toEqual(cited);
      expect(every.slice(cited.length).map(([, count]) => count)).toEqual(
        Array.from({ length: PAPER_COUNT - cited.length }, () => null),
      );
      const first = await sorted(direction, 2);
      expect(valuesOf(first.result)).toEqual(cited.slice(0, 2));
    },
  );

  it("is a number that a filter compares, and that an annotation reads from its paper", async () => {
    const { result } = await outcome(
      { filter: `${FIELD} >= 3` },
      { citations },
    );
    expect(rowsOf(result)).toEqual([CITED]);
    const annotations = await outcome(
      {
        fields: ["item.indexedKey", `item.${FIELD}`],
        filter: `item.${FIELD} != null`,
      },
      { citations, dataset: ANNOTATIONS },
    );
    expect(
      new Set(
        annotations.result.rows!.map(({ values }) => JSON.stringify(values)),
      ),
    ).toEqual(
      new Set([
        JSON.stringify({
          "item.indexedKey": "ART2FULLg4815",
          [`item.${FIELD}`]: 2,
        }),
      ]),
    );
  });

  it.each([
    [ITEMS, FIELD],
    [ANNOTATIONS, `item.${FIELD}`],
  ])(
    "is about the citing libraries, whatever libraries the query of $id reads",
    async (dataset, field) => {
      const model: CitationsModel = {
        cites: [
          ["CNF2TEXT", "ART2FULL"],
          ["GRP2BK22g4815", "ART2FULL"],
          ["GRP2BK22g4815", "TIE2AAAA"],
        ],
      };
      const countsIn = async (libraries: Partial<ItemQueryRequest>) => {
        const { result } = await outcome(
          { fields: [field], filter: `${field} != null`, ...libraries },
          { citations: model, dataset },
        );
        return new Set(result.rows!.map(({ values }) => values[field]));
      };
      const libraries = [personal];
      expect(await countsIn({ libraries })).toEqual(new Set([1]));
      expect(
        await countsIn({ libraries, citingLibraries: [personal, group] }),
      ).toEqual(new Set(dataset === ITEMS ? [2, 1] : [2]));
    },
  );

  it("does not change the papers of cites:", async () => {
    const { result } = await outcome(
      {
        search: `cites:${CITED}`,
        libraries: [personal],
        citingLibraries: [personal, group],
      },
      {
        citations: {
          cites: [
            ["CNF2TEXT", CITED],
            ["GRP2BK22g4815", CITED],
          ],
        },
      },
    );
    expect(rowsOf(result)).toEqual(["CNF2TEXT"]);
  });

  it("comes with the state of the citations, which another query does not read", async () => {
    const updating = { _tag: "Ready", updating: true } as const;
    const read = await outcome(
      { fields: [FIELD] },
      { citations: { ...citations, state: updating } },
    );
    expect(read.result.citations).toEqual(updating);
    const model = searchModel(database.sqlite, { citations });
    let reads = 0;
    const port: SearchPort = {
      ...model,
      citations: (request) => {
        reads++;
        return model.citations(request);
      },
    };
    const { result } = await outcome({ fields: ["title"] }, { port });
    expect(result.citations).toBeUndefined();
    expect(reads).toBe(0);
  });

  it.each([{ citations: null }, { port: null }])(
    "is null, not 0, for a source that keeps no text of PDFs",
    async (setup) => {
      const { result } = await outcome({ fields: [FIELD] }, setup);
      expect(new Set(valuesOf(result).map(([, count]) => count))).toEqual(
        new Set([null]),
      );
      expect(result.citations).toEqual({
        _tag: "Unavailable",
        reason: "pdf-text",
      });
    },
  );
});
