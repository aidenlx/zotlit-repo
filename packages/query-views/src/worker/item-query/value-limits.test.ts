import { it } from "@effect/vitest";
import { Effect } from "effect";
import { beforeAll, expect } from "vitest";

import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkAnnotations,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { nameDictionary } from "@zotlit/item-query/name-dictionary";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { answerView } from "./answer.ts";

import { answerText } from "#__fixtures__/item-query/answer-text.ts";

const scenario = openScenarioDatabase(connectClient);
beforeAll(() => {
  const { sqlite } = scenario;
  seedBulkLibrary(sqlite, 1000);
  sqlite
    .prepare("insert into itemDataValues(value) values (?)")
    .run(`${"word ".repeat(600)}end`);
  sqlite.exec(`
    insert into itemData select itemID, fieldID, (select max(valueID) from itemDataValues)
    from items, fieldsCombined where libraryID = 3 and fieldName = 'abstractNote' and custom = 0;
    insert into itemDataValues(value) values ('2024-07-15');
    insert into itemData select itemID, fieldID, (select max(valueID) from itemDataValues)
    from items, fieldsCombined where libraryID = 3 and fieldName = 'date' and custom = 0;
    insert into tags(name) select key from items where libraryID = 3;
    insert into itemTags select itemID, tagID, 0 from items join tags on name = key where libraryID = 3;
    insert into creators(firstName, lastName, fieldMode)
    with recursive n(i) as (values(1) union all select i+1 from n where i<4999)
    select 'Researcher', 'Author ' || i, 0 from n;
    insert into creators(firstName, lastName, fieldMode) values ('U. L.', 'Ali', 0);
    insert into itemCreators select itemID, creatorID, 1, creatorID from items, creators
    where itemID in (select itemID from items where libraryID = 3 order by itemID limit 250) and firstName in ('Researcher','U. L.')
      and (itemID = (select min(itemID) from items where libraryID = 3)
        or creatorID in (select creatorID from creators where firstName = 'Researcher' order by creatorID limit 350));
  `);
  seedBulkAnnotations(sqlite, 200);
  return () => scenario.close();
});

const job = {
  command: "zotlit:query",
  schema: false,
  scope: {
    mode: "selected",
    libraries: [{ type: "group", groupID: BULK_LIBRARY.groupID }],
  },
} as const;

const abstracts = {
  fields: ["key", "formula.n"],
  filter: "abstractNote != null",
  limit: 1000,
};
const teams = {
  fields: ["key", "formula.n"],
  filter: "creators.length >= 100",
  limit: 250,
};
const formulas = nameDictionary([
  ["original", "if(abstractNote, abstractNote, title)"],
  ["words", 'formula.original.split(" ")'],
  ["count", "formula.words.length"],
]);
const cases: readonly (readonly [
  string,
  Partial<Omit<DecodedQuery, "libraries">>,
  number,
  boolean?,
])[] = [
  ["all keys", {}, 1000],
  ["one paper per tag", { group: "tags[].name", limit: 1 }, 1002],
  [
    "abstract word counts",
    {
      fields: ["key", "formula.words"],
      filter: "abstractNote != null",
      formulas: nameDictionary([
        ["words", "abstractNote.split(/\\s+/).length"],
      ]),
      limit: 250,
    },
    250,
  ],
  [
    "sibling annotations",
    {
      filter:
        "annotations.filter(value.attachment.annotations.filter(value.text).length > 0).length > 0",
      limit: 1,
    },
    1,
  ],
  [
    "large teams",
    { fields: ["creators"], filter: "creators.length >= 100", limit: 250 },
    250,
  ],
  ["one paper per author", { group: "creators[].fullName", limit: 1 }, 5001],
  ["title order", { sort: [{ field: "title", direction: "asc" }] }, 1000],
  ["one paper per title", { group: "title", limit: 1 }, 1000],
  ["absent author", { filter: 'creators.named("Lovelace")', limit: 1 }, 0],
  ["last author", { filter: 'creators.named("U. L. Ali")', limit: 1 }, 1],
  [
    "stored fields",
    { fields: ["date", "custom", "annotations[].position"] },
    1000,
  ],
  ...['abstractNote.replace(/\\s+/g, " ")', "abstractNote.split(/\\s+/)"].map(
    (n) =>
      [
        n,
        { ...abstracts, formulas: nameDictionary([["n", n]]) },
        1000,
        true,
      ] as const,
  ),
  ...[
    "creators.map(value.lower())",
    "creators.sort()",
    "creators.unique()",
  ].map(
    (n) =>
      [
        n,
        { ...teams, formulas: nameDictionary([["n", n]]) },
        250,
        true,
      ] as const,
  ),
  [
    "count first",
    {
      fields: ["key", "formula.count", "formula.original"],
      formulas,
      limit: 1000,
    },
    1000,
  ],
  [
    "original first",
    {
      fields: ["key", "formula.original", "formula.count"],
      formulas,
      limit: 1000,
    },
    1000,
  ],
];

it.effect.each(cases)(
  "returns the view and CSV for %s",
  ([, request, count, online]) =>
    Effect.gen(function* () {
      const view = {
        from: "items",
        fields: ["key"],
        limit: null,
        ...request,
      } as const;
      const reply = yield* answerView({ ...job, view }, {});
      expect(reply.view).toMatchObject({
        kind: "result",
        result: { returnedCount: count },
      });
      if (online && reply.view.kind === "result") {
        let rowsFrom = 0;
        while (rowsFrom < count) {
          const page = yield* answerView(
            { ...job, view: { ...view, rowsFrom } },
            {},
          ).pipe(
            Effect.provideService(ItemQueryDatabase, {
              client: scenario.db,
              budgetBytes: 32 * 1024 ** 2,
            }),
          );
          if (page.view.kind !== "result")
            return expect.fail(JSON.stringify(page.view));
          const { rows, returnedCount } = page.view.result;
          expect(returnedCount).toBeGreaterThan(0);
          expect(rows).toEqual(
            reply.view.result.rows?.slice(rowsFrom, rowsFrom + returnedCount),
          );
          rowsFrom += returnedCount;
        }
        expect(rowsFrom).toBe(count);
      }
      const csv = yield* answerText(
        {
          ...job,
          dataset: "items",
          query: { ...view, format: "csv", libraries: null },
        },
        {
          identity: Effect.succeed({
            vault: { name: "Research", path: "/vault" },
            source: {
              kind: "file",
              id: "fixture",
              databasePath: "/fixture.sqlite",
            },
          }),
        },
      );
      expect(csv.trimEnd().split("\n")).toHaveLength(count + 1);
    }).pipe(Effect.provideService(ItemQueryDatabase, { client: scenario.db })),
);
