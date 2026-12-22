import { Cause, Effect, Exit, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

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
  ItemQueryError,
  ItemQuerySearch,
  ITEMS,
} from "./index.ts";
import { openQuerySources } from "./query-sources.ts";
import { planRequest } from "./request.ts";
import { ItemQueryScheduler } from "./scheduler.ts";
import type { PlannedSearch } from "./search-conditions.ts";
import type { Tuning } from "./tuning.ts";

const { personal, group } = SCENARIO_LIBRARIES;
const LIBRARIES = [personal, group];

let database: ScenarioDatabase<NodeDatabaseClient>;

function addAuthor(
  key: string,
  [firstName, lastName]: readonly [string, string],
  {
    fieldMode = 0,
    libraryID = personal.libraryID,
  }: { fieldMode?: 0 | 1; libraryID?: number } = {},
) {
  const { sqlite } = database;
  const { creatorID } = sqlite
    .prepare(
      "insert into creators (firstName, lastName, fieldMode) values (?, ?, ?) returning creatorID",
    )
    .get(firstName, lastName, fieldMode) as { creatorID: number };
  sqlite
    .prepare(
      `insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex) values (
        (select itemID from items where key = ?1 and libraryID = ?3), ?2,
        (select creatorTypeID from creatorTypes where creatorType = 'author'),
        (select count(*) from itemCreators where itemID = (select itemID from items where key = ?1 and libraryID = ?3)))`,
    )
    .run(key, creatorID, libraryID);
}

beforeAll(() => {
  database = openScenarioDatabase(connectClient, { annotations: true });
  const { tagID } = database.sqlite
    .prepare("insert into tags (name) values ('Théorie') returning tagID")
    .get() as { tagID: number };
  database.sqlite
    .prepare(
      "insert into itemTags (itemID, tagID, type) values ((select itemID from items where key = 'CNF2TEXT'), ?, 0)",
    )
    .run(tagID);
  database.sqlite.exec(
    "update itemAnnotations set color = '#ff6666' where itemID in (select itemID from items where key in ('ANN2HGHT', 'ANN2GRUP'))",
  );
  for (const [name, key] of [
    ["Gruppenarbeit", "GRP2BK22"],
    ["Papierkorb", "TRS2SHED"],
  ] as const) {
    const tag = database.sqlite
      .prepare("insert into tags (name) values (?) returning tagID")
      .get(name) as { tagID: number };
    database.sqlite
      .prepare(
        "insert into itemTags (itemID, tagID, type) values ((select itemID from items where key = ?), ?, 0)",
      )
      .run(key, tag.tagID);
  }
  addAuthor("RPT2NDTE", ["三", "张"]);
  addAuthor("ALS2CNFL", ["Hans", "Müller"]);
  addAuthor("ALS2CNFL", ["Antonín", "Dvořák"]);
  addAuthor("TIE2CCCC", ["Michael I.", "Posner"]);
  addAuthor("TIE2CCCC", ["Nicolas P.", "Rougier"]);
  addAuthor("UNI2CDE2", ["Ida", "Straße"]);
  addAuthor("UNI2CDE2", ["Karen", "Østergaard"]);
  addAuthor("UNI2CDE2", ["Emile", "Durkheim"]);
  addAuthor("UNI2CDE2", ["", "王小明"], { fieldMode: 1 });
  addAuthor("UNI2CDE2", ["四", "李"]);
  addAuthor("UNI2CDE2", ["", "Royal Society"], { fieldMode: 1 });
  addAuthor("TRS2SHED", ["Tobias", "Trashwell"]);
  addAuthor("GRP2BK22", ["Greta", "Groupmann"], {
    libraryID: group.libraryID,
  });
});

afterAll(() => {
  database.close();
});

type Request = Omit<ItemQueryRequest, "libraries"> &
  Partial<Pick<ItemQueryRequest, "libraries">>;

async function outcome(
  dataset: QueryDataset,
  request: Request,
  {
    port = searchModel(database.sqlite),
    tuning,
  }: { port?: SearchPort; tuning?: Partial<Tuning> } = {},
) {
  return runEffect(
    collectQuery(dataset, {
      libraries: LIBRARIES,
      fields: [],
      ...request,
    }).pipe(Effect.provideService(ItemQuerySearch, port)),
    {
      client: database.db,
      scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
      tuning,
    },
  );
}

async function result(
  dataset: QueryDataset,
  request: Request,
  port?: SearchPort,
): Promise<QueryResult> {
  const { exit } = await outcome(dataset, request, { port });
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}

async function ordered(dataset: QueryDataset, request: Request) {
  return (await result(dataset, request)).rows!.map((row) => row.indexedKey);
}

async function keys(dataset: QueryDataset, search: string) {
  return (await ordered(dataset, { search })).toSorted();
}

async function failure(request: Request) {
  const { exit, events } = await outcome(ITEMS, request);
  if (!Exit.isFailure(exit)) throw new Error("the query did not fail.");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None" || !Schema.is(ItemQueryError)(error.value))
    throw new Error(String(exit.cause));
  expect(events.filter((event) => event.type === "statement")).toEqual([]);
  return error.value;
}

async function planned(
  dataset: QueryDataset,
  search: string,
  libraries = LIBRARIES,
): Promise<PlannedSearch> {
  const { exit } = await runEffect(
    Effect.gen(function* () {
      const sources = yield* openQuerySources;
      const plan = yield* planRequest(dataset, { search, libraries }, sources);
      return plan.search!;
    }),
    { client: database.db },
  );
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}

const PAPERS = [
  "ALS2CNFL",
  "ART2FULL",
  "ART2FULLg4815",
  "BK2MNTH2",
  "CHP2YEAR",
  "CNF2TEXT",
  "GRP2BK22g4815",
  "RPT2NDTE",
  "TIE2AAAA",
  "TIE2BBBB",
  "TIE2CCCC",
  "UNI2CDE2",
];
const without = (...removed: string[]) =>
  PAPERS.filter((key) => !removed.includes(key));

describe("the keys of a condition", () => {
  it.each([
    ["tag:methods", ["ALS2CNFL", "ART2FULL"]],
    ["TAG:methods", ["ALS2CNFL", "ART2FULL"]],
    ["Tag：methods", ["ALS2CNFL", "ART2FULL"]],
    ["-tag:methods", without("ALS2CNFL", "ART2FULL")],
    ['collection:"teaching/METHODS"', ["BK2MNTH2"]],
  ])(
    "reads %j in any letter case, with - to exclude and ： as :",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );
});

describe("the value of a condition", () => {
  it.each([
    ["tag:to-read", ["ART2FULL", "ART2FULLg4815", "BK2MNTH2"]],
    ["tag:ECLAIR", ["UNI2CDE2"]],
    ["tag:THEORIE", ["CNF2TEXT"]],
    ['tag:"100%_raw\\path"', ["UNI2CDE2"]],
    ["tag:to", []],
  ])("compares the whole folded tag name: %j", async (search, expected) => {
    expect(await keys(ITEMS, search)).toEqual(expected);
  });

  it.each([
    ["tag:THEORIE", ["CNF2TEXT"]],
    ["tag:to-read", ["ART2FULL", "ART2FULLg4815", "BK2MNTH2"]],
    ["tag:to", []],
  ])(
    "finds the same tags when it reads one tag name in each page: %j",
    async (search, expected) => {
      const { exit, events } = await outcome(
        ITEMS,
        { search },
        { tuning: { scanPageSize: 1 } },
      );

      if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
      expect(exit.value.rows!.map((row) => row.indexedKey).toSorted()).toEqual(
        expected,
      );
      expect(
        events.filter(
          (event) =>
            event.type === "statement" &&
            event.statement.reader === "tag-names",
        ).length,
      ).toBeGreaterThan(1);
    },
  );

  it.each([
    [
      "collection:methods",
      ["ART2FULL", "BK2MNTH2", "CHP2YEAR", "GRP2BK22g4815"],
    ],
    ["collection:Thesis", ["ART2FULL", "CHP2YEAR"]],
    ["collection:thesis/methods", ["ART2FULL", "CHP2YEAR"]],
    ["collection:esis/methods", []],
    ["collection:old", []],
  ])(
    "finds a collection whose path ends with the value at a /, with its subcollections: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    ["author:lovelace", ["ART2FULL", "ART2FULLg4815", "CNF2TEXT"]],
    ["author:muller", ["ALS2CNFL"]],
    ["author:dvorak", ["ALS2CNFL"]],
    ['author:"Posner Michael"', ["TIE2CCCC"]],
    ['author:"Nicolas Rougier"', ["TIE2CCCC"]],
    ['author:"Michael Rougier"', []],
    ["author:pos", []],
    ["author:张三", ["RPT2NDTE"]],
    ['author:"三 张"', ["RPT2NDTE"]],
    ["author:张", ["RPT2NDTE"]],
    ["author:三张", ["RPT2NDTE"]],
    ["author:张四", []],
  ])(
    "finds a creator with each word of the value, in any order, and a CJK name without its space: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    ["year:2020", ["ART2FULL", "ART2FULLg4815"]],
    [
      "year:2019..2021",
      [
        "ALS2CNFL",
        "ART2FULL",
        "ART2FULLg4815",
        "BK2MNTH2",
        "TIE2AAAA",
        "TIE2BBBB",
        "TIE2CCCC",
      ],
    ],
    [
      "year:2021..2019",
      [
        "ALS2CNFL",
        "ART2FULL",
        "ART2FULLg4815",
        "BK2MNTH2",
        "TIE2AAAA",
        "TIE2BBBB",
        "TIE2CCCC",
      ],
    ],
    ["year:2022..", ["GRP2BK22g4815", "UNI2CDE2"]],
    ["year:..2018", ["CHP2YEAR"]],
    ["year:２０１９", ["BK2MNTH2"]],
  ])("reads the year forms: %j", async (search, expected) => {
    expect(await keys(ITEMS, search)).toEqual(expected);
  });

  it("fails a year that is no year form before it reads the database, and gives the forms", async () => {
    const error = await failure({ search: "attention year:recent" });

    expect(error).toMatchObject({
      _tag: "ItemQueryError",
      code: "invalid-search",
      location: { argument: "search" },
    });
    expect(error.hint).toContain("2019, 2015..2019, 2015.. or ..1990");
  });

  it.each([
    ["type:book", ["BK2MNTH2", "GRP2BK22g4815"]],
    ['type:"Book Section"', ["ALS2CNFL", "CHP2YEAR"]],
    ["type:图书章节", ["ALS2CNFL", "CHP2YEAR"]],
    [
      "type:JOURNAL-ARTICLE",
      [
        "ART2FULL",
        "ART2FULLg4815",
        "TIE2AAAA",
        "TIE2BBBB",
        "TIE2CCCC",
        "UNI2CDE2",
      ],
    ],
    ["type:novel", []],
  ])(
    "reads a type from its id or its English or Chinese label, with no case, space or -: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    ["color:RED", ["ART2FULL", "ART2FULLg4815"]],
    ["color:#123456", ["ART2FULL"]],
    ["color:#FF6666", ["ART2FULL", "ART2FULLg4815"]],
    ["color:pink", []],
  ])(
    "reads a color from its palette name or a hex value: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );
});

describe("a value that does not exist", () => {
  it.each(["tag:to", "type:novel", "color:pink", "collection:old"])(
    "removes no row when %j is excluded",
    async (search) => {
      expect(await keys(ITEMS, `-${search}`)).toEqual(PAPERS);
    },
  );

  it("marks a tag, a collection, a type and a color name that no Target Library has, and no hex value", async () => {
    const { conditions } = await planned(
      ITEMS,
      "tag:to tag:TO-READ type:novel color:pink color:#abcdef collection:old collection:methods",
    );

    expect(
      conditions
        .flat()
        .map(({ key, value, unknown }) => [key, value, unknown ?? false]),
    ).toEqual([
      ["tag", "to", true],
      ["tag", "TO-READ", false],
      ["type", "novel", true],
      ["color", "pink", true],
      ["color", "#abcdef", false],
      ["collection", "old", true],
      ["collection", "methods", false],
    ]);
  });

  it("marks a tag that only another Library or only a paper in the trash has", async () => {
    const marks = async (libraries: typeof LIBRARIES) =>
      (
        await planned(ITEMS, "tag:gruppenarbeit tag:PAPIERKORB", libraries)
      ).conditions
        .flat()
        .map(({ value, unknown }) => [value, unknown ?? false]);

    expect(await marks([personal])).toEqual([
      ["gruppenarbeit", true],
      ["PAPIERKORB", true],
    ]);
    expect(await marks(LIBRARIES)).toEqual([
      ["gruppenarbeit", false],
      ["PAPIERKORB", true],
    ]);
  });

  it("gives no row for a tag that only another Library has, and removes none when it is excluded", async () => {
    const inPersonal = async (search: string) =>
      (await ordered(ITEMS, { search, libraries: [personal] })).toSorted();

    expect(await inPersonal("tag:gruppenarbeit")).toEqual([]);
    expect(await inPersonal("-tag:gruppenarbeit")).toEqual(
      PAPERS.filter((key) => !key.endsWith("g4815")),
    );
    expect(await keys(ITEMS, "tag:gruppenarbeit")).toEqual(["GRP2BK22g4815"]);
  });
});

describe("an author that no Target Library has", () => {
  const CREATOR_READERS = new Set([
    "max-creator-id",
    "creator-names",
    "creator-use",
  ]);

  async function answer(
    search: string,
    {
      libraries = LIBRARIES,
      tuning,
    }: { libraries?: typeof LIBRARIES; tuning?: Partial<Tuning> } = {},
  ) {
    const { exit, events } = await outcome(
      ITEMS,
      { search, libraries },
      { tuning },
    );
    if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
    return {
      rows: exit.value.rows!.length,
      marks: exit.value
        .search!.conditions.flat()
        .map(({ value, unknown }) => [value, unknown ?? false]),
      creatorStatements: events.filter(
        (event) =>
          event.type === "statement" &&
          CREATOR_READERS.has(event.statement.reader),
      ).length,
    };
  }

  it.each(["author:Nobody", "author:Nobody exact"])(
    "marks the author when the answer of %j has no row",
    async (search) => {
      expect(await answer(search)).toMatchObject({
        rows: 0,
        marks: [["Nobody", true]],
      });
    },
  );

  it("does not mark an author that a creator has when its word gives no row", async () => {
    expect(await answer("author:posner nowhere")).toMatchObject({
      rows: 0,
      marks: [["posner", false]],
    });
  });

  it.each([
    ["author:posner", [["posner", false]]],
    ["exact -author:nobody", [["nobody", false]]],
    [
      "author:nobody OR author:posner",
      [
        ["nobody", false],
        ["posner", false],
      ],
    ],
  ])(
    "reads no creator and marks no author when the answer of %j has rows",
    async (search, marks) => {
      const read = await answer(search);

      expect(read.rows).toBeGreaterThan(0);
      expect(read).toMatchObject({ marks, creatorStatements: 0 });
    },
  );

  it("marks an excluded author and an author of an OR group when the answer has no row", async () => {
    expect(
      (await answer("-author:nobody (author:posner OR author:nemo) nowhere"))
        .marks,
    ).toEqual([
      ["nobody", true],
      ["posner", false],
      ["nemo", true],
    ]);
  });

  it.each([
    [
      "author:posner year:1800",
      [
        ["posner", false],
        ["1800", false],
      ],
    ],
    [
      "-author:nobody year:1800",
      [
        ["nobody", true],
        ["1800", false],
      ],
    ],
    [
      "(author:posner OR author:nobody) year:1800",
      [
        ["posner", false],
        ["nobody", true],
        ["1800", false],
      ],
    ],
  ])(
    "marks only an author that no creator has when another condition of %j leaves no row",
    async (search, marks) => {
      expect(await answer(search)).toMatchObject({ rows: 0, marks });
    },
  );

  it("marks an author whose only paper is in the trash or in another Library", async () => {
    expect(await answer("author:trashwell")).toMatchObject({
      rows: 0,
      marks: [["trashwell", true]],
    });
    expect(
      await answer("author:groupmann", { libraries: [personal] }),
    ).toMatchObject({ rows: 0, marks: [["groupmann", true]] });
    expect(await answer("author:groupmann")).toMatchObject({
      rows: 1,
      marks: [["groupmann", false]],
    });
  });

  it.each([
    ["muller", false],
    ["MÜLLER", false],
    ["dvorak antonin", false],
    ["strasse", false],
    ["ostergaard", false],
    ["émile durkheim", false],
    ["张", false],
    ["张三", false],
    ["三张", false],
    ["李四", false],
    ["王小明", false],
    ["society", false],
    ["royal society", false],
    ["mueller", true],
    ["strase", true],
    ["小明", true],
  ])(
    "reads each creator that the author rule finds for %j, with accents, ß, ø, Chinese names and one-field names",
    async (value, marked) => {
      const read = await answer(`author:"${value}" nowhere`, {
        tuning: { scanPageSize: 2 },
      });

      expect(read.marks).toEqual([[value, marked]]);
      expect(read.creatorStatements).toBeGreaterThan(2);
    },
  );
});

describe("the same key more than one time", () => {
  it.each([
    ["year:2018 year:2022", ["CHP2YEAR", "GRP2BK22g4815"]],
    ["year:2018,2022", ["CHP2YEAR", "GRP2BK22g4815"]],
    ["type:book type:report", ["BK2MNTH2", "GRP2BK22g4815", "RPT2NDTE"]],
    ["type:book，report", ["BK2MNTH2", "GRP2BK22g4815", "RPT2NDTE"]],
    ["color:#123456,red", ["ART2FULL", "ART2FULLg4815"]],
  ])(
    "means one of them for a year, a type and a color: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    ["tag:to-read tag:methods", ["ART2FULL"]],
    ["author:muller author:dvorak", ["ALS2CNFL"]],
    ["author:muller author:posner", []],
    ["collection:methods collection:thesis", ["ART2FULL", "CHP2YEAR"]],
  ])(
    "means all of them for a tag, an author and a collection: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    [
      "-year:2020 -year:2021",
      without(
        "ALS2CNFL",
        "ART2FULL",
        "ART2FULLg4815",
        "TIE2AAAA",
        "TIE2BBBB",
        "TIE2CCCC",
      ),
    ],
    ["-type:book,report", without("BK2MNTH2", "GRP2BK22g4815", "RPT2NDTE")],
  ])("excludes each excluded value: %j", async (search, expected) => {
    expect(await keys(ITEMS, search)).toEqual(expected);
  });
});

describe("a group that OR joins", () => {
  it.each([
    ["tag:to-read", "tag:theorie"],
    ["author:muller", "author:posner"],
    ["collection:thesis", "collection:teaching"],
  ])(
    "means one of them for %j OR %j with no word, with or without parentheses",
    async (one, other) => {
      const [first, second] = [
        await keys(ITEMS, one),
        await keys(ITEMS, other),
      ];
      const either = [...new Set([...first, ...second])].toSorted();
      expect(either).not.toEqual(first);
      expect(either).not.toEqual(second);
      expect({
        joined: await keys(ITEMS, `${one} OR ${other}`),
        enclosed: await keys(ITEMS, `(${one} OR ${other})`),
      }).toEqual({ joined: either, enclosed: either });
    },
  );

  it.each([
    "year:2018 OR year:2022",
    "(year:2018 OR year:2022)",
    "type:book OR type:report",
    "color:#123456 OR color:red",
  ])(
    "means the same as a list for a year, a type and a color: %j",
    async (search) => {
      expect(await keys(ITEMS, search)).toEqual(
        await keys(
          ITEMS,
          search.replaceAll(/[()]/gu, "").replaceAll(/ OR \w+:/gu, ","),
        ),
      );
    },
  );

  it("keeps each match of a unit or a paper that has one of the tags of a group, with words", async () => {
    expect(await matched(ITEMS, "exact tag:method")).toEqual([]);
    expect(await matched(ITEMS, "exact tag:method OR tag:methods")).toEqual([
      ["ART2FULL", 2, ["ART2FULL", "ANN2HGHT"]],
    ]);
  });

  it("gives the search port one set of tag names for a tag group", async () => {
    const { hit, filter: row } = await planned(
      ITEMS,
      "exact tag:to-read OR tag:theorie",
    );

    expect(row).toBe('match.tags.containsAny("To-Read", "to-read", "Théorie")');
    expect(hit?.tags).toEqual([["To-Read", "to-read", "Théorie"]]);
  });

  it.each([
    "color:red OR color:yellow",
    "color:red,yellow",
    "color:red color:yellow",
    "(color:red OR color:yellow)",
  ])(
    "puts the positive conditions of a color in one group of the answer: %j",
    async (search) => {
      const answer = (await result(ITEMS, { search: `exact ${search}` }))
        .search!;
      expect({
        conditions: answer.conditions,
        filter: answer.filter,
        rest: answer.rest,
      }).toEqual({
        conditions: [
          [
            { key: "color", value: "red", excluded: false },
            { key: "color", value: "yellow", excluded: false },
          ],
        ],
        filter: '(match.colorName == "red" || match.colorName == "yellow")',
        rest: "exact",
      });
    },
  );

  it("merges the positive groups of a year at the place of the first one, and keeps each excluded value in a group of its own", async () => {
    const { conditions } = (
      await result(ITEMS, {
        search: "-color:red,green year:2018 tag:methods year:2020 OR year:2022",
      })
    ).search!;

    expect(
      conditions.map((group) =>
        group.map(
          ({ key, value, excluded }) => `${excluded ? "-" : ""}${key}:${value}`,
        ),
      ),
    ).toEqual([
      ["-color:red"],
      ["-color:green"],
      ["year:2018", "year:2020", "year:2022"],
      ["tag:methods"],
    ]);
  });

  it.each([
    [ITEMS, "(exact OR excerpt) tag:method OR tag:methods"],
    [ANNOTATIONS, "(exact OR excerpt) tag:method OR tag:methods"],
    [ITEMS, "exact OR excerpt author:lovelace OR author:muller"],
    [ATTACHMENTS, '"self attention" OR excerpt color:red OR color:yellow'],
  ])(
    "gives a rest with OR between the terms of a group and no parenthesis, which gives the same rows with the filter: %s %j",
    async (dataset, search) => {
      const answer = await result(dataset, { search });
      const { filter, rest } = answer.search!;
      expect(rest ?? "").not.toMatch(/[()]/u);
      const again = await result(dataset, {
        ...(rest === null ? {} : { search: rest }),
        ...(filter === null ? {} : { filter }),
      });
      expect(again.rows).toEqual(answer.rows);
      expect(again.search!.terms).toEqual(answer.search!.terms);
    },
  );
});

describe("a form of the search that the engine does not read", () => {
  it("names the first part in the order of the text when the search has two", async () => {
    const error = await failure({
      search: "memory -(exact excerpt) tag:x OR tag:y OR author:z",
    });

    expect({
      form: error.diagnostic.form,
      span: error.diagnostic.location?.span,
    }).toEqual({
      form: "excluded-parentheses",
      span: { from: 7, to: 23 },
    });
  });

  it.each([
    ["memory OR tag:x", "word-or-condition", "memory OR tag:x"],
    [
      "author:(Posner OR Petersen)",
      "word-or-condition",
      "author:(Posner OR Petersen)",
    ],
    ["exact tag:x OR author:y", "two-keys", "tag:x OR author:y"],
    ["exact OR -excerpt", "excluded-in-or", "exact OR -excerpt"],
    ["(memory OR tag:x)", "word-or-condition", "memory OR tag:x"],
    ["exact (tag:x OR author:y)", "two-keys", "tag:x OR author:y"],
    ["(exact OR -excerpt)", "excluded-in-or", "exact OR -excerpt"],
    [
      "(exact OR excerpt memory)",
      "more-in-parentheses",
      "(exact OR excerpt memory)",
    ],
    ["((exact OR excerpt))", "nested-parentheses", "((exact OR excerpt))"],
    ["memory -(exact excerpt)", "excluded-parentheses", "-(exact excerpt)"],
  ] as const)(
    "fails %j before it reads the database, with the kind of the form, the span of the part and the form to write",
    async (search, form, part) => {
      const error = await failure({ search });
      const span = {
        from: search.indexOf(part),
        to: search.indexOf(part) + part.length,
      };

      expect({
        code: error.code,
        form: error.diagnostic.form,
        location: error.location,
        at: error.diagnostic.location?.span,
        excerpt: error.diagnostic.excerpt?.at,
        names: error.message.includes(JSON.stringify(part)),
        action: error.hint.length > 0,
      }).toEqual({
        code: "invalid-search",
        form,
        location: { argument: "search", span },
        at: span,
        excerpt: part,
        names: true,
        action: true,
      });
    },
  );
});

describe("the action of a form that the engine does not read", () => {
  it.each([
    [
      "memory OR tag:x",
      "Join only words, such as memory OR attention, or only conditions of one key, such as tag:a OR tag:b. For a word or a condition, do one search for the word and one search for the condition.",
    ],
    [
      "author:(Posner OR Petersen)",
      "Write author:Posner OR author:Petersen, with the key before each value.",
    ],
    [
      "memory tag:(a OR b OR c)",
      "Write tag:a OR tag:b OR tag:c, with the key before each value.",
    ],
    ["-tag:(a OR b)", "Write -tag:a -tag:b, with the key before each value."],
    [
      "memory -(exact excerpt)",
      "Put a - before each word to exclude, such as -memory -attention. The search then removes each match that has one of these words.",
    ],
  ])("gives a form that a search can use for %j", async (search, hint) => {
    expect((await failure({ search })).hint).toBe(hint);
  });
});

describe("a full-width parenthesis", () => {
  it.each([
    "exact tag:methods）",
    "（exact tag:methods）",
    "（exact tag:methods",
  ])(
    "gives the rows of the same parenthesis in ASCII, and of the condition with no parenthesis: %j",
    async (search) => {
      const rows = await keys(ITEMS, "exact tag:methods");
      expect(rows).not.toEqual([]);
      expect({
        fullWidth: await keys(ITEMS, search),
        ascii: await keys(ITEMS, search.replace("（", "(").replace("）", ")")),
      }).toEqual({ fullWidth: rows, ascii: rows });
    },
  );
});

describe("the unit of a condition with no word", () => {
  it.each([
    ["color:red", ["ART2FULL", "ART2FULLg4815"]],
    ["-color:red", without("ART2FULL", "ART2FULLg4815")],
    ["color:red -color:yellow", ["ART2FULLg4815"]],
    ["color:red tag:method", ["ART2FULLg4815"]],
    ["color:#123456 tag:method", []],
    ["color:#123456 tag:methods", ["ART2FULL"]],
    ["color:red tag:to-read", ["ART2FULL", "ART2FULLg4815"]],
    ["tag:method", ["ART2FULL", "ART2FULLg4815"]],
    ["-tag:method", without("ART2FULL", "ART2FULLg4815")],
  ])(
    "is the row of Items: positive annotation conditions hold on one annotation, and an excluded one is the complement: %j",
    async (search, expected) => {
      expect(await keys(ITEMS, search)).toEqual(expected);
    },
  );

  it.each([
    ["color:red", ["PDF2GRUPg4815", "PDF2LIVE"]],
    ["color:red tag:method", ["PDF2GRUPg4815"]],
    ["color:#123456", ["PDF2LINK"]],
    [
      "tag:to-read",
      ["PDF2GRUPg4815", "PDF2LINK", "PDF2LIVE", "URL2LIVE", "WEB2LIVE"],
    ],
    ["tag:to-read type:book", []],
  ])(
    "is the row of Attachments, with the paper as item: %j",
    async (search, expected) => {
      expect(await keys(ATTACHMENTS, search)).toEqual(expected);
    },
  );

  it.each([
    ["color:red", ["ANN2GRUPg4815", "ANN2HGHT"]],
    [
      "-color:yellow",
      [
        "ANL2IMAG",
        "ANL2INK2",
        "ANL2TEXT",
        "ANL2UNDR",
        "ANN2GRUPg4815",
        "ANN2HGHT",
      ],
    ],
    ["color:red tag:method", ["ANN2GRUPg4815"]],
    ["color:red tag:to-read", ["ANN2GRUPg4815", "ANN2HGHT"]],
    [
      "type:journalArticle color:yellow",
      [
        "ANN2BAD2",
        "ANN2IMAG",
        "ANN2INK2",
        "ANN2LINK",
        "ANN2NOTE",
        "ANN2TEXT",
        "ANN2UNDR",
      ],
    ],
  ])("is the annotation on Annotations: %j", async (search, expected) => {
    expect(await keys(ANNOTATIONS, search)).toEqual(expected);
  });
});

describe("words and conditions on the paper", () => {
  it.each([
    [ITEMS, "methods type:book", ["BK2MNTH2", "GRP2BK22g4815"]],
    [ITEMS, "methods -type:book", ["CHP2YEAR"]],
    [ITEMS, "exact year:2020 author:lovelace", ["ART2FULL", "ART2FULLg4815"]],
    [ANNOTATIONS, "formatted color:yellow -tag:method", []],
    [
      ANNOTATIONS,
      "excerpt color:#123456",
      ["ANL2IMAG", "ANL2INK2", "ANL2TEXT", "ANL2UNDR"],
    ],
  ])(
    "keep the matched rows that the conditions keep: %j",
    async (dataset, search, expected) => {
      expect(await keys(dataset, search)).toEqual(expected);
    },
  );
});

describe("a positive color with words", () => {
  it("reads the annotation hits only", async () => {
    expect(await keys(ITEMS, "exact")).toEqual(["ART2FULL", "ART2FULLg4815"]);
    expect(await keys(ITEMS, "exact color:red")).toEqual(["ART2FULL"]);
  });
});

async function matched(
  dataset: QueryDataset,
  search: string,
  { port, limit }: { port?: SearchPort; limit?: number } = {},
) {
  const { rows } = await result(
    dataset,
    { search, fields: ["matchCount", "matches"], limit },
    port,
  );
  return rows!
    .map((row): [string, number, string[]] => [
      row.indexedKey,
      row.values.matchCount as number,
      (row.values.matches as readonly { key: string }[]).map(({ key }) => key),
    ])
    .toSorted(([a], [b]) => a.localeCompare(b));
}

describe("the conditions on the match, with words", () => {
  it("keep the annotation matches of a positive color, and not a paper with the color in one place and the word in another", async () => {
    expect(await matched(ITEMS, "excerpt color:red")).toEqual([
      ["ART2FULLg4815", 1, ["ANN2GRUP"]],
    ]);
    expect(await keys(ATTACHMENTS, "excerpt color:red")).toEqual([
      "PDF2GRUPg4815",
    ]);
  });

  it("remove the annotation matches of an excluded color and keep the other matches", async () => {
    expect(await matched(ITEMS, "exact")).toEqual([
      ["ART2FULL", 2, ["ART2FULL", "ANN2HGHT"]],
      ["ART2FULLg4815", 1, ["ART2FULL"]],
    ]);
    expect(await matched(ITEMS, "exact -color:red")).toEqual([
      ["ART2FULL", 1, ["ART2FULL"]],
      ["ART2FULLg4815", 1, ["ART2FULL"]],
    ]);
    expect(await keys(ITEMS, "excerpt -color:red")).toEqual(["ART2FULL"]);
  });

  it("keep each match of a paper that has the tag", async () => {
    expect(await matched(ITEMS, "exact tag:methods")).toEqual([
      ["ART2FULL", 2, ["ART2FULL", "ANN2HGHT"]],
    ]);
  });

  it("keep an annotation that has the tag, and no match whose annotation and paper lack it", async () => {
    const [, every] = (await matched(ITEMS, "excerpt"))[0]!;
    const linked = ["ANL2IMAG", "ANL2INK2", "ANL2TEXT", "ANL2UNDR"];

    expect(await matched(ITEMS, "excerpt tag:method")).toEqual([
      ["ART2FULL", every - linked.length, expect.not.arrayContaining(linked)],
      ["ART2FULLg4815", 1, ["ANN2GRUP"]],
    ]);
    expect(await keys(ITEMS, "exact tag:method")).toEqual([]);
  });

  it.each([
    "excerpt color:red",
    "exact -color:red",
    "excerpt tag:method",
    "excerpt -tag:method",
  ])(
    "give the same rows and match counts when the search reads below a window of one hit: %j",
    async (search) => {
      const counts = (rows: Awaited<ReturnType<typeof matched>>) =>
        rows.map(([key, count]) => [key, count]);
      expect(
        counts(
          await matched(ITEMS, search, {
            port: searchModel(database.sqlite, { window: 1 }),
            limit: 10,
          }),
        ),
      ).toEqual(counts(await matched(ITEMS, search)));
    },
  );

  it("remove each match where the annotation or its paper has an excluded tag", async () => {
    expect(await matched(ITEMS, "exact -tag:methods")).toEqual([
      ["ART2FULLg4815", 1, ["ART2FULL"]],
    ]);
    expect(await matched(ITEMS, "excerpt -tag:method")).toEqual([
      ["ART2FULL", 4, ["ANL2IMAG", "ANL2INK2", "ANL2TEXT"]],
    ]);
  });
});

async function matchedBy(dataset: QueryDataset, request: Request) {
  const { rows } = await result(dataset, {
    ...request,
    fields: ["matchCount", "matches"],
  });
  return rows!
    .map((row): [string, number, string[]] => [
      row.indexedKey,
      row.values.matchCount as number,
      (row.values.matches as readonly { key: string }[]).map(({ key }) => key),
    ])
    .toSorted(([a], [b]) => a.localeCompare(b));
}

describe("the tag family", () => {
  it.each([
    [ITEMS, "tag:attachment-method", ["ART2FULL"]],
    [ATTACHMENTS, "tag:attachment-method", ["PDF2LINK"]],
    [
      ANNOTATIONS,
      "tag:attachment-method",
      ["ANL2IMAG", "ANL2INK2", "ANL2TEXT", "ANL2UNDR", "ANN2BAD2", "ANN2LINK"],
    ],
    [ITEMS, "-tag:attachment-method", without("ART2FULL")],
  ] as const)(
    "finds on %s for %j each row whose line has the tag on an attachment",
    async (dataset, search, expected) => {
      expect(await keys(dataset, search)).toEqual(expected);
    },
  );

  it("keeps with words each match whose attachment has the tag", async () => {
    const onLinkedPdf = [
      "ANL2IMAG",
      "ANL2INK2",
      "ANL2TEXT",
      "ANL2UNDR",
      "ANN2BAD2",
      "ANN2LINK",
    ];
    const [found, ...more] = await matched(
      ITEMS,
      "excerpt tag:attachment-method",
    );
    expect({ more, key: found![0], count: found![1] }).toEqual({
      more: [],
      key: "ART2FULL",
      count: onLinkedPdf.length,
    });
    expect(onLinkedPdf).toEqual(expect.arrayContaining(found![2]));
  });

  it.each([
    [ITEMS, "color:#123456 tag:attachment-method", ["ART2FULL"]],
    [ATTACHMENTS, "color:#123456 tag:attachment-method", ["PDF2LINK"]],
    [ITEMS, "color:#123456 tag:method", []],
    [ATTACHMENTS, "color:#123456 tag:method", []],
  ] as const)(
    "holds a positive color and a positive tag on one annotation with no word, the tag also on its attachment or paper: %s %j",
    async (dataset, search, expected) => {
      expect(await keys(dataset, search)).toEqual(expected);
    },
  );
});

describe("a condition on match in the filter", () => {
  it.each([
    ["excerpt", 'match.colorName == "red"', "excerpt color:red"],
    ["exact", 'match.colorName != "red"', "exact -color:red"],
    ["excerpt", 'match.color == "#FF6666"', "excerpt color:#ff6666"],
    [
      "excerpt",
      '(match.colorName == "red" || match.color == "#ffd400")',
      "excerpt color:red,yellow",
    ],
    ["excerpt", 'match.tags.contains("method")', "excerpt tag:method"],
    ["excerpt", '!match.tags.contains("method")', "excerpt -tag:method"],
    [
      "exact",
      'match.tags.containsAny("method", "methods")',
      "exact (tag:method OR tag:methods)",
    ],
    [
      "excerpt",
      '(key != "NONE" && match.colorName == "red") && match.tags.contains("method")',
      "excerpt color:red tag:method",
    ],
    [
      "excerpt tag:method",
      'match.colorName == "red"',
      "excerpt tag:method color:red",
    ],
  ])(
    "gives with the search %j and the filter %s the rows and matches of %j",
    async (search, filter, written) => {
      const expected = await matchedBy(ITEMS, { search: written });
      expect(expected).not.toEqual([]);
      expect(await matchedBy(ITEMS, { search, filter })).toEqual(expected);
    },
  );

  it("lists in the action of a refused condition on match each form that the search takes, and no other", async () => {
    const { hint: action } = await failure({
      search: "excerpt",
      filter: 'match.color == "red"',
    });
    const listed = (form: string) =>
      [" ", ","].some((before) =>
        [",", " or ", ";"].some((after) =>
          action.includes(`${before}${form}${after}`),
        ),
      );
    const forms = [
      ...[
        ["colorName", '"red"'],
        ["color", '"#ff6666"'],
        ["text", '"red"'],
      ].flatMap(([field, value]) =>
        ["==", "!=", ">"].map(
          (operator) => `match.${field} ${operator} ${value}`,
        ),
      ),
      ...[
        ["contains", '"x"'],
        ["contains", '"x", "y"'],
        ["containsAny", '"x", "y"'],
        ["containsAll", '"x", "y"'],
      ].flatMap(([method, names]) =>
        ["", "!"].map((not) => `${not}match.tags.${method}(${names})`),
      ),
    ];
    const taken: string[] = [];
    for (const form of forms) {
      const { exit } = await outcome(ITEMS, {
        search: "excerpt",
        filter: form,
      });
      if (Exit.isSuccess(exit)) taken.push(form);
    }
    expect(forms.filter(listed)).toEqual(taken);
    expect(taken).toContain('!match.tags.containsAny("x", "y")');
  });

  it("meets the colors of the search and of the filter", async () => {
    expect(
      await matchedBy(ITEMS, {
        search: "excerpt color:red,yellow",
        filter: 'match.colorName == "red"',
      }),
    ).toEqual(await matchedBy(ITEMS, { search: "excerpt color:red" }));
    expect(
      await matchedBy(ITEMS, {
        search: "excerpt color:red",
        filter: 'match.colorName == "yellow"',
      }),
    ).toEqual([]);
  });

  it.each([
    [{ filter: 'match.colorName == "red"' }, "match-without-search", [0, 5]],
    [
      { search: "tag:method", filter: 'match.tags.contains("x")' },
      "match-without-search",
      [0, 5],
    ],
    [
      {
        search: "excerpt",
        filter: 'title.contains("a") || match.colorName == "red"',
      },
      "invalid-filter",
      [23, 28],
    ],
    [
      { search: "excerpt", filter: '!(match.colorName == "red")' },
      "invalid-filter",
      [0, 27],
    ],
    [
      { search: "excerpt", filter: 'match.color == "red"' },
      "invalid-filter",
      [0, 20],
    ],
    [
      {
        search: "excerpt",
        filter: 'formula.matched == "red"',
        formulas: { matched: "match.colorName" },
      },
      "invalid-filter",
      [0, 5],
    ],
  ] as const)(
    "refuses %j with %s before it reads the database",
    async (request, code, [from, to]) => {
      const error = await failure(request);
      expect({ code: error.code, span: error.location.span }).toEqual({
        code,
        span: { from, to },
      });
    },
  );
});

describe("the search of the answer", () => {
  const roundTrip = async (dataset: QueryDataset, search: string) => {
    const answer = await result(dataset, { search });
    const { filter, rest } = answer.search!;
    const again = await result(dataset, {
      ...(rest === null ? {} : { search: rest }),
      ...(filter === null ? {} : { filter }),
    });
    expect(again.rows).toEqual(answer.rows);
    return answer.search!;
  };

  it("gives the words, the rest, the coverage of each index and the number of matches of each kind for a search with only words", async () => {
    const search = await roundTrip(ITEMS, "exact");

    expect(search).toEqual({
      terms: [[expect.objectContaining({ text: "exact", excluded: false })]],
      conditions: [],
      filter: null,
      rest: "exact",
      hints: [],
      indexes: [
        {
          index: "items",
          state: { _tag: "Ready", updating: false },
          cut: false,
        },
        {
          index: "units",
          state: { _tag: "Ready", updating: false },
          cut: false,
        },
      ],
      found: {
        item: { count: 2, atLeast: false },
        annotation: { count: 1, atLeast: false },
        note: { count: 0, atLeast: false },
        abstract: { count: 0, atLeast: false },
      },
    });
  });

  it("gives the conditions and their filter, no rest and no index for a search with only conditions", async () => {
    const search = await roundTrip(ITEMS, "tag:to-read -type:book");

    expect(search).toMatchObject({
      terms: [],
      conditions: [
        [{ key: "tag", value: "to-read", excluded: false }],
        [{ key: "type", value: "book", excluded: true }],
      ],
      rest: null,
      hints: [],
      indexes: [],
    });
    expect(search.filter).toContain('"To-Read"');
  });

  it.each([
    ["color:red", ["ANN2GRUPg4815", "ANN2HGHT"]],
    ["color:red tag:methods", ["ANN2HGHT"]],
    ["tag:to-read", []],
    ["tag:method tag:to-read -color:yellow", ["ANN2GRUPg4815"]],
    ["type:journalArticle -color:red", null],
    ["exact color:red", null],
  ])(
    "gives the annotations that meet each condition, one of them by itself: %j",
    async (search, expected) => {
      const { annotations } = (await result(ITEMS, { search })).search!;
      const met =
        annotations === undefined
          ? null
          : (await result(ANNOTATIONS, { filter: annotations })).rows!.map(
              ({ indexedKey }) => indexedKey,
            );
      expect(met?.toSorted() ?? null).toEqual(expected);
    },
  );

  it("splits a search with words and conditions into the filter on the row and the rest", async () => {
    const search = await roundTrip(
      ITEMS,
      "exact color:red,yellow author:lovelace",
    );

    expect(search).toMatchObject({
      conditions: [
        [
          { key: "color", value: "red", excluded: false },
          { key: "color", value: "yellow", excluded: false },
        ],
        [{ key: "author", value: "lovelace", excluded: false }],
      ],
      filter:
        '(match.colorName == "red" || match.colorName == "yellow") && creators.named("lovelace")',
      rest: "exact",
      indexes: [
        {
          index: "units",
          state: { _tag: "Ready", updating: false },
          cut: false,
        },
      ],
    });
  });

  it("writes a span of years in parentheses, so that each part of the top-level && is one row", async () => {
    expect(
      (await planned(ITEMS, "exact year:2015..2019 author:lovelace")).filter,
    ).toBe(
      '(date.year >= 2015 && date.year <= 2019) && creators.named("lovelace")',
    );
    expect((await planned(ITEMS, "-year:2015..2019")).filter).toBe(
      "!(date.year >= 2015 && date.year <= 2019)",
    );
    expect((await planned(ATTACHMENTS, "year:2015..")).filter).toBe(
      "item.date.year >= 2015",
    );
  });

  it("puts each condition on Annotations with words in the filter, and only the words in the rest", async () => {
    const search = await roundTrip(
      ANNOTATIONS,
      "formatted tag:method -color:red",
    );

    expect({ filter: search.filter, rest: search.rest }).toEqual({
      filter: 'hasTag("method") && colorName != "red"',
      rest: "formatted",
    });
  });

  it.each([
    [
      ANNOTATIONS,
      "formatted tag:method OR tag:methods",
      'hasTag("method", "methods")',
    ],
    [
      ITEMS,
      "tag:to-read OR tag:theorie",
      'hasTag("To-Read", "to-read", "Théorie")',
    ],
  ] as const)(
    "writes a tag group as one hasTag with each name in the filter on %s: %j",
    async (dataset, search, filter) => {
      expect((await roundTrip(dataset, search)).filter).toBe(filter);
    },
  );

  it("marks a value that no Target Library has", async () => {
    const search = await roundTrip(ITEMS, "exact tag:nowhere -type:novel");

    expect(search.conditions).toEqual([
      [{ key: "tag", value: "nowhere", excluded: false, unknown: true }],
      [{ key: "type", value: "novel", excluded: true, unknown: true }],
    ]);
  });

  it("gives the operator hint", async () => {
    const search = await roundTrip(ITEMS, "exact AND literature");

    expect(search.hints).toEqual([{ kind: "operator", text: "AND" }]);
  });

  it("reads an OR with no term on one side as nothing, and gives the skipped hint", async () => {
    const search = await roundTrip(ITEMS, "OR exact OR");

    expect({
      rows: (await result(ITEMS, { search: "OR exact OR" })).rows,
      search: { terms: search.terms, rest: search.rest, hints: search.hints },
    }).toEqual({
      rows: (await result(ITEMS, { search: "exact" })).rows,
      search: {
        terms: [[{ text: "exact", quoted: false, excluded: false }]],
        rest: "exact",
        hints: [{ kind: "skipped", text: "OR" }],
      },
    });
  });
});

describe("matches with a search that has only conditions", () => {
  it.each(["matches", "matchCount"])(
    "make %s a request error that says the search has only conditions",
    async (field) => {
      const error = await failure({ search: "tag:methods", fields: [field] });

      expect(error).toMatchObject({
        code: "matches-without-search",
        location: { argument: "fields", index: 0 },
      });
      expect(error.message).toContain("the search has only conditions");
    },
  );
});

describe("conditions with no word", () => {
  it("read no index and give the rows of the filter in the default order of the dataset", async () => {
    let finds = 0;
    const model = searchModel(database.sqlite);
    const port: SearchPort = {
      ...model,
      find: (request) => {
        finds++;
        return model.find(request);
      },
    };

    const answer = await result(ITEMS, { search: "type:journalArticle" }, port);

    expect(finds).toBe(0);
    expect(answer.query.sort).toEqual(ITEMS.defaultSort);
    expect(answer.rows!.map((row) => row.indexedKey)).toEqual(
      await ordered(ITEMS, { filter: 'itemType == "journalArticle"' }),
    );
  });

  it("fail the sort field relevance before they read the database", async () => {
    const error = await failure({
      search: "tag:methods",
      sort: [{ field: "relevance", direction: "asc" }],
    });

    expect(error).toMatchObject({
      code: "relevance-without-search",
      location: { argument: "sort", index: 0 },
    });
  });

  it.each([
    ["", "The search is empty."],
    ["   ", "The search is empty."],
  ])(
    "give the search %j a text that fits a search with nothing in it",
    async (search, message) => {
      const error = await failure({ search });

      expect(error).toMatchObject({ code: "invalid-search" });
      expect(error.message).toContain(message);
    },
  );

  it("refuse a word to exclude with conditions and no word to find, and name the filter", async () => {
    const error = await failure({ search: "-memory author:Posner" });

    expect(error).toMatchObject({
      code: "invalid-search",
      location: { argument: "search" },
    });
    expect(error.message).toContain(
      "A word to exclude needs a word to find, and the conditions alone do not count.",
    );
    expect(error.hint).toContain("!title.icontains");
  });

  it.each(["|", "( )", "- --", '""'])(
    "and no word make the search %j a request error that says so",
    async (search) => {
      const error = await failure({ search });

      expect(error).toMatchObject({
        code: "invalid-search",
        location: { argument: "search" },
      });
      expect(error.message).toContain(
        "has no word with a letter or a number, and no condition",
      );
    },
  );
});

describe("the conditions on the row in the filter", () => {
  it("join the filter of the request, which the answer keeps as it was given", async () => {
    const filter = 'itemType == "book"';
    const answer = await result(ITEMS, { search: "tag:to-read", filter });

    expect(answer.rows!.map((row) => row.indexedKey)).toEqual(["BK2MNTH2"]);
    expect(answer.query.filter).toBe(filter);
  });

  it("give no warning of their own, and the warnings of the request filter point into its text", async () => {
    const filter = 'title.contains("x") || collections.within("Nowhere")';
    const answer = await result(ITEMS, {
      search: "collection:nowhere",
      filter,
    });

    expect(answer.rows).toEqual([]);
    expect(answer.warnings).toMatchObject([
      {
        code: "unknown-collection",
        location: {
          argument: "filter",
          span: {
            from: filter.indexOf('"Nowhere"'),
            to: filter.indexOf('"Nowhere"') + '"Nowhere"'.length,
          },
        },
      },
    ]);
    expect(answer.warnings).toHaveLength(1);
  });

  const ROUND_TRIPS: readonly [QueryDataset, string, string?][] = [
    [ITEMS, "tag:to-read -color:yellow"],
    [ITEMS, "color:red tag:method year:2015.."],
    [ITEMS, "author:三张 -type:book"],
    [ITEMS, "methods collection:methods -year:2019"],
    [ITEMS, "exact color:yellow author:lovelace", 'library == "personal"'],
    [ATTACHMENTS, "-color:red tag:to-read"],
    [ATTACHMENTS, "formatted type:journalArticle"],
    [ANNOTATIONS, "formatted -color:yellow,red tag:method"],
    [ANNOTATIONS, "color:#123456,red author:lovelace", "pageIndex >= 0"],
  ];

  it.each(ROUND_TRIPS)(
    "give the rows of the request with the rest as search and the lowered text in the filter on %s: %j",
    async (dataset, search, filter) => {
      const { rest, filter: row } = await planned(dataset, search);
      const lowered = [filter, row].filter((part) => part != null);

      expect(
        await ordered(dataset, {
          ...(rest === null ? {} : { search: rest }),
          ...(lowered.length > 0 && {
            filter: lowered.map((part) => `(${part})`).join(" && "),
          }),
        }),
      ).toEqual(await ordered(dataset, { search, ...(filter && { filter }) }));
    },
  );
});

describe("the parts of a search for the search port", () => {
  it("keep the words in the rest, write each condition on the match as a part of the filter, and give the hit condition", async () => {
    const search = await planned(
      ITEMS,
      'memory color:red,yellow "self attention" -tag:eclair tag:to-read author:lovelace -word',
    );

    expect(search.rest).toBe('memory "self attention" -word');
    expect(search.filter).toBe(
      '(match.colorName == "red" || match.colorName == "yellow") && !match.tags.containsAny("eclair", "Éclair") && match.tags.containsAny("To-Read", "to-read") && creators.named("lovelace")',
    );
    expect(search.hit).toEqual({
      colors: ["#ff6666", "#ffd400"],
      notColors: [],
      tags: [["To-Read", "to-read"]],
      notTags: ["eclair", "Éclair"],
    });
    expect(search.kinds).toEqual(["annotation"]);
  });

  it("give an operator hint for || and && between words, which stay out of the words", async () => {
    const { hints, terms } = await planned(ITEMS, "memory || attention && x");

    expect({ hints, terms: terms.flat().map((term) => term.text) }).toEqual({
      hints: [
        { kind: "operator", text: "||" },
        { kind: "operator", text: "&&" },
      ],
      terms: ["memory", "attention", "x"],
    });
  });

  it.each(["color:,", "tag:)", "-tag:."])(
    "read a key with a value made only of punctuation as a word, and no condition: %j",
    async (part) => {
      const { conditions, terms } = await planned(ITEMS, `memory ${part}`);

      expect({
        conditions,
        terms: terms.flat().map(({ text, excluded }) => [text, excluded]),
      }).toEqual({
        conditions: [],
        terms: [
          ["memory", false],
          [part.replace(/^-/u, ""), part.startsWith("-")],
        ],
      });
    },
  );

  it("give an operator hint for AND, NOT and | between words, and no hint for a parenthesis", async () => {
    const { hints, terms } = await planned(
      ITEMS,
      "(memory attention) | NOT tag:theory) and",
    );

    expect(hints).toEqual([
      { kind: "operator", text: "|" },
      { kind: "operator", text: "NOT" },
    ]);
    expect(terms.flat().map((term) => term.text)).toEqual([
      "(memory",
      "attention)",
      "NOT",
      "and",
    ]);
  });
});
