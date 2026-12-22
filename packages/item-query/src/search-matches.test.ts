import { Cause, Effect, Exit } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { readSearchUnits, searchModel } from "./__fixtures__/search-model.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type {
  ItemQueryRequest,
  MarksRequest,
  MatchRange,
  QueryDataset,
  QueryResult,
  SearchHit,
  SearchPort,
} from "./index.ts";
import { ANNOTATIONS, collectQuery, ItemQuerySearch, ITEMS } from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

const { personal } = SCENARIO_LIBRARIES;

const filler = (length: number) => "lorem ".repeat(length / 6);
const word = (length: number) => "m".repeat(length);

/** quetzal at 300, again across the end of the snippet at 455, and once more after it at 512. */
const MIDDLE = `${filler(300)}quetzal ${word(146)} quetzal ${filler(48)} quetzal`;
const START = `quokka ${filler(396)}`;
const END = `${filler(396)}wombat`;
/** dingo at 101, with a surrogate pair where the snippet starts (61) and where it ends (261). */
const PAIRS = `${filler(60)}🧪 ${word(37)} dingo ${word(152)} 🧪 ${filler(60)}`;

const ABSTRACTS: Readonly<Record<string, string>> = {
  RPT2NDTE: MIDDLE,
  ALS2CNFL: START,
  CNF2TEXT: END,
  BK2MNTH2: PAIRS,
};

const databases = new DisposableStack();
let annotated: ScenarioDatabase<NodeDatabaseClient>;

beforeAll(() => {
  annotated = databases.use(
    openScenarioDatabase(connectClient, { annotations: true }),
  );
  for (const [key, text] of Object.entries(ABSTRACTS)) {
    const { lastInsertRowid } = annotated.sqlite
      .prepare("insert into itemDataValues (value) values (?)")
      .run(text);
    annotated.sqlite
      .prepare(
        `insert into itemData (itemID, fieldID, valueID) values (
          (select itemID from items where key = ?),
          (select fieldID from fieldsCombined where fieldName = 'abstractNote'), ?)`,
      )
      .run(key, lastInsertRowid);
  }
});

afterAll(() => {
  databases.dispose();
});

interface Setup {
  readonly dataset?: QueryDataset;
  readonly port?: SearchPort;
}

async function outcome(request: ItemQueryRequest, setup: Setup = {}) {
  const { dataset = ITEMS, port = searchModel(annotated.sqlite) } = setup;
  return runEffect(
    collectQuery(dataset, request).pipe(
      Effect.provideService(ItemQuerySearch, port),
    ),
    {
      client: annotated.db,
      scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
    },
  );
}

async function result(
  request: Omit<ItemQueryRequest, "libraries">,
  setup?: Setup,
): Promise<QueryResult> {
  const { exit } = await outcome({ libraries: [personal], ...request }, setup);
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}

async function valuesOf(
  request: Omit<ItemQueryRequest, "libraries">,
  setup?: Setup,
) {
  const { rows } = await result(request, setup);
  return Object.fromEntries(rows!.map((row) => [row.indexedKey, row.values]));
}

/** A port that finds these units in this order for each search, and reads their marks from the model, keeping each unit that marks() reads. */
function listedPort(
  units: readonly Pick<SearchHit, "kind" | "key">[],
  read: MarksRequest["units"][number][] = [],
): SearchPort {
  const model = searchModel(annotated.sqlite);
  const known = readSearchUnits(annotated.sqlite);
  const hits = units.map((unit): SearchHit => {
    const found = known.find(
      (each) =>
        each.kind === unit.kind &&
        each.key === unit.key &&
        each.libraryID === personal.libraryID,
    );
    if (!found) throw new Error(`no search unit ${JSON.stringify(unit)}`);
    const { fields: _fields, pageLabel: _pageLabel, ...hit } = found;
    return hit;
  });
  return {
    find: () =>
      Effect.succeed({
        hits,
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
        next: null,
      }),
    findNext: () => Effect.succeed({ hits: [], indexes: [], next: null }),
    namedPapers: () => Effect.succeed(null),
    newestPapers: () => Effect.succeed(null),
    marks: (request) =>
      Effect.suspend(() => {
        read.push(...request.units);
        return model.marks(request);
      }),
  };
}

describe("the search fields of a row", () => {
  it.each([
    ["matches", "matches tells where the search matched each row"],
    ["matchCount", "matchCount is the number of matches of each row"],
  ])(
    "fails the field %s with no search before it reads the database, and tells what the field gives",
    async (field, gives) => {
      const { exit, events } = await outcome({
        libraries: [personal],
        fields: ["title", field],
      });
      if (!Exit.isFailure(exit)) throw new Error("the query did not fail.");
      const error = Cause.findErrorOption(exit.cause);

      expect(events.filter((event) => event.type === "statement")).toEqual([]);
      expect(error._tag === "Some" && error.value).toMatchObject({
        _tag: "ItemQueryError",
        code: "matches-without-search",
        location: { argument: "fields", index: 1, path: "fields[1]" },
        message: `${gives}, and the request has no search.`,
      });
    },
  );

  it.each([
    ["a sort", { sort: [{ field: "matchCount", direction: "desc" }] }],
    ["a group", { group: "matches" }],
    ["a filter", { filter: "matchCount > 1" }],
    [
      "a formula",
      { fields: ["title", "formula.n"], formulas: { n: "matchCount + 1" } },
    ],
  ] as const)(
    "tells that a search field is valid only in fields when %s reads it",
    async (_, part) => {
      const { exit } = await outcome({
        libraries: [personal],
        search: "kahneman",
        fields: ["title"],
        ...part,
      });
      if (!Exit.isFailure(exit)) throw new Error("the query did not fail.");
      const error = Cause.findErrorOption(exit.cause);
      if (error._tag !== "Some" || error.value._tag !== "ItemQueryError")
        throw new Error("the query has no ItemQueryError.");

      expect(error.value.code).toBe("unknown-field");
      expect(error.value.message).toMatch(
        /"match(?:es|Count)" is valid only in fields, with a search\.$/,
      );
      expect(error.value.hint).toMatch(/give match(?:es|Count) in fields\.$/);
    },
  );

  it("keeps the order of the fields", async () => {
    const values = await valuesOf({
      search: "lovelace",
      fields: ["matchCount", "title", "matches"],
    });

    expect(Object.keys(values.ART2FULL!)).toEqual([
      "matchCount",
      "title",
      "matches",
    ]);
  });

  it("gives the hits of the row in relevance order, each with the field, the snippet and the ranges of its match", async () => {
    const values = await valuesOf({
      search: "exact",
      fields: ["matches", "matchCount"],
    });

    expect(values.ART2FULL).toEqual({
      matches: [
        {
          kind: "item",
          key: "ART2FULL",
          field: "title",
          snippet: "Exact Matching in Literature Review",
          ranges: [[0, 5]],
        },
        {
          kind: "annotation",
          key: "ANN2HGHT",
          field: "text",
          snippet: "an exact match",
          ranges: [[3, 8]],
        },
      ],
      matchCount: 2,
    });
  });

  it("shows the first 3 hits of a row and counts all of them", async () => {
    const port = listedPort([
      { kind: "item", key: "ART2FULL" },
      { kind: "annotation", key: "ANN2HGHT" },
      { kind: "annotation", key: "ANN2UNDR" },
      { kind: "annotation", key: "ANN2NOTE" },
      { kind: "annotation", key: "ANN2IMAG" },
    ]);

    const { ART2FULL } = await valuesOf(
      { search: "any", fields: ["matches", "matchCount"] },
      { port },
    );

    expect({
      keys: (ART2FULL!.matches as { key: string }[]).map(({ key }) => key),
      count: ART2FULL!.matchCount,
    }).toEqual({ keys: ["ART2FULL", "ANN2HGHT", "ANN2UNDR"], count: 5 });
  });
});

describe("a path below a search field", () => {
  const MATCHES = "matches tells where the search matched each row";
  const MATCH_COUNT = "matchCount is the number of matches of each row";

  it.each([
    ["matches.snippet", "matches", MATCHES],
    ["matches[0].ranges", "matches", MATCHES],
    ["matchCount.value", "matchCount", MATCH_COUNT],
  ])(
    "fails %s in fields with the hint of the search field %s",
    async (path, field, gives) => {
      const { exit } = await outcome({
        libraries: [personal],
        search: "kahneman",
        fields: ["title", path],
      });
      if (!Exit.isFailure(exit)) throw new Error("the query did not fail.");
      const error = Cause.findErrorOption(exit.cause);
      if (error._tag !== "Some" || error.value._tag !== "ItemQueryError")
        throw new Error("the query has no ItemQueryError.");

      expect({
        code: error.value.code,
        message: error.value.message,
        hint: error.value.hint,
      }).toEqual({
        code: "unknown-field",
        message: `"${path}" is a path below the search field ${field}: fields take ${field} only as a whole.`,
        hint: `Remove ${path} here. ${gives}: give ${field} in fields.`,
      });
    },
  );
});

describe("the field of a match", () => {
  it("takes the first field of the item record that has a range: the title before the creators", async () => {
    const values = await valuesOf({
      search: "exact lovelace",
      fields: ["matches"],
    });
    const creators = await valuesOf({
      search: "lovelace",
      fields: ["matches"],
    });

    expect({
      both: values.ART2FULL!.matches,
      creators: creators.ART2FULL!.matches,
    }).toEqual({
      both: [
        {
          kind: "item",
          key: "ART2FULL",
          field: "title",
          snippet: "Exact Matching in Literature Review",
          ranges: [[0, 5]],
        },
      ],
      creators: [
        {
          kind: "item",
          key: "ART2FULL",
          field: "creators",
          snippet: "Ada Lovelace; World Health Organization",
          ranges: [[4, 12]],
        },
      ],
    });
  });

  it("takes the comment of an annotation before its text, and gives the page label", async () => {
    const both = await valuesOf(
      { search: "formatted comment", fields: ["matches"] },
      { dataset: ANNOTATIONS },
    );
    const text = await valuesOf(
      { search: "formatted", fields: ["matches"] },
      { dataset: ANNOTATIONS },
    );

    expect({
      both: both.ANN2UNDR!.matches,
      text: text.ANN2UNDR!.matches,
    }).toEqual({
      both: [
        {
          kind: "annotation",
          key: "ANN2UNDR",
          field: "comment",
          pageLabel: "iv",
          snippet: "<b>Comment</b>",
          ranges: [[3, 10]],
        },
      ],
      text: [
        {
          kind: "annotation",
          key: "ANN2UNDR",
          field: "text",
          pageLabel: "iv",
          snippet: "A <i>formatted</i> excerpt",
          ranges: [[5, 14]],
        },
      ],
    });
  });

  it("gives the match of a child note on the row of its paper, with the text of the note and no page label, and no row on Annotations", async () => {
    const items = await valuesOf({
      search: "child",
      fields: ["matches", "matchCount"],
    });
    const annotations = await valuesOf(
      { search: "child", fields: ["matches"] },
      { dataset: ANNOTATIONS },
    );

    expect({ items, annotations }).toEqual({
      items: {
        ART2FULL: {
          matches: [
            {
              kind: "note",
              key: "NTE2CHLD",
              field: "note",
              snippet: "Child note",
              ranges: [[0, 5]],
            },
          ],
          matchCount: 1,
        },
      },
      annotations: {},
    });
  });

  it("takes the first field with text when no field has a range", async () => {
    const port = listedPort([
      { kind: "annotation", key: "ANN2UNDR" },
      { kind: "annotation", key: "ANL2IMAG" },
      { kind: "item", key: "BK2MNTH2" },
    ]);

    const values = await valuesOf(
      { search: "zebra", fields: ["matches"] },
      { dataset: ANNOTATIONS, port },
    );
    const items = await valuesOf(
      { search: "zebra", fields: ["matches"] },
      { port },
    );

    expect({
      comment: values.ANN2UNDR!.matches,
      text: values.ANL2IMAG!.matches,
      title: items.BK2MNTH2!.matches,
    }).toEqual({
      comment: [
        {
          kind: "annotation",
          key: "ANN2UNDR",
          field: "comment",
          pageLabel: "iv",
          snippet: "<b>Comment</b>",
          ranges: [],
        },
      ],
      text: [
        {
          kind: "annotation",
          key: "ANL2IMAG",
          field: "text",
          snippet: "Linked excerpt",
          ranges: [],
        },
      ],
      title: [
        {
          kind: "item",
          key: "BK2MNTH2",
          field: "title",
          snippet: "Methods for Everyone",
          ranges: [],
        },
      ],
    });
  });
});

describe("the snippet of a match", () => {
  const snippet = async (search: string, key: string) => {
    const values = await valuesOf({ search, fields: ["matches"] });
    const [match] = values[key]!.matches as {
      snippet: string;
      ranges: unknown;
    }[];
    return { snippet: match!.snippet, ranges: match!.ranges };
  };

  it("cuts 200 units from 40 units before the first range, with … at each cut side, and moves the ranges into the cut, clipped to it", async () => {
    expect(await snippet("quetzal", "RPT2NDTE")).toEqual({
      snippet: `…${MIDDLE.slice(260, 460)}…`,
      ranges: [
        [41, 48],
        [196, 201],
      ],
    });
  });

  it("starts the cut at the start of the text, with … only at its end", async () => {
    expect(await snippet("quokka", "ALS2CNFL")).toEqual({
      snippet: `${START.slice(0, 200)}…`,
      ranges: [[0, 6]],
    });
  });

  it("ends the cut at the end of the text, with … only at its start", async () => {
    expect(await snippet("wombat", "CNF2TEXT")).toEqual({
      snippet: `…${END.slice(END.length - 200)}`,
      ranges: [[195, 201]],
    });
  });

  it("gives a note one line break between two blocks and none at its ends, before the cut, and keeps each range on its words", async () => {
    const noteMatch = async (text: string, words: readonly string[]) => {
      const ranges = words.map((word): MatchRange => {
        const start = text.indexOf(word);
        return [start, start + word.length];
      });
      const port: SearchPort = {
        ...listedPort([{ kind: "note", key: "NTE2CHLD" }]),
        marks: (request) =>
          Effect.succeed(
            request.units.map(() => ({
              pageLabel: null,
              fields: [{ field: "note", text, ranges }],
            })),
          ),
      };
      const values = await valuesOf(
        { search: "memory", fields: ["matches"] },
        { port },
      );
      const [match] = values.ART2FULL!.matches as {
        snippet: string;
        ranges: MatchRange[];
      }[];
      return {
        snippet: match!.snippet,
        marked: match!.ranges.map(([start, end]) =>
          match!.snippet.slice(start, end),
        ),
      };
    };
    const blocks = Array.from(
      { length: 25 },
      (_, index) => `block${String(index).padStart(2, "0")}`,
    );

    expect(
      await noteMatch(
        "\nReading notes\n\nFirst \n  \nmemory of the\n\n\nharbour\n\n",
        ["memory", "the\n\n\nharbour"],
      ),
    ).toEqual({
      snippet: "Reading notes\nFirst\nmemory of the\nharbour",
      marked: ["memory", "the\nharbour"],
    });
    expect(await noteMatch(blocks.join("\n\n\n"), ["block24"])).toEqual({
      snippet: blocks.join("\n"),
      marked: ["block24"],
    });
  });

  it("leaves out a surrogate pair that a side of the cut would split", async () => {
    const cut = await snippet("dingo", "BK2MNTH2");

    expect(cut).toEqual({
      snippet: `…${PAIRS.slice(62, 260)}…`,
      ranges: [[40, 45]],
    });
    expect(cut.snippet.isWellFormed()).toBe(true);
  });
});

describe("the reads of the search fields", () => {
  const rows = [
    { kind: "item", key: "ART2FULL" },
    { kind: "item", key: "BK2MNTH2" },
    { kind: "item", key: "CHP2YEAR" },
    { kind: "item", key: "CNF2TEXT" },
    { kind: "item", key: "RPT2NDTE" },
  ] as const;
  const itemIDs = (keys: readonly string[]) =>
    keys.map(
      (key) =>
        (
          annotated.sqlite
            .prepare("select itemID from items where key = ? and libraryID = ?")
            .get(key, personal.libraryID) as { itemID: number }
        ).itemID,
    );

  it("reads the marks of the returned rows only", async () => {
    const read: MarksRequest["units"][number][] = [];

    const { rows: returned } = await result(
      { search: "any", fields: ["matches"], limit: 2 },
      { port: listedPort(rows, read) },
    );

    expect(returned!.map((row) => row.indexedKey)).toEqual([
      "ART2FULL",
      "BK2MNTH2",
    ]);
    expect(read).toEqual(
      itemIDs(["ART2FULL", "BK2MNTH2"]).map((itemID, place) => ({
        kind: "item",
        itemID,
        key: ["ART2FULL", "BK2MNTH2"][place],
        libraryID: personal.libraryID,
      })),
    );
  });

  it("reads no marks for matchCount alone", async () => {
    const read: MarksRequest["units"][number][] = [];

    const values = await valuesOf(
      { search: "any", fields: ["matchCount"] },
      { port: listedPort(rows, read) },
    );

    expect(read).toEqual([]);
    expect(values.ART2FULL).toEqual({ matchCount: 1 });
  });
});
