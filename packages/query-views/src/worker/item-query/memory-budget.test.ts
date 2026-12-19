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
import { ItemQueryTuning, nameDictionary } from "@zotlit/item-query";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { answerView } from "./answer.ts";

import { answerText } from "#__fixtures__/item-query/answer-text.ts";

const scenario = openScenarioDatabase(connectClient);
beforeAll(() => {
  const { sqlite } = scenario;
  seedBulkLibrary(sqlite, 250);
  sqlite
    .prepare("insert into itemDataValues(value) values (?)")
    .run(`${"word ".repeat(400)}end`);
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
    where libraryID = 3 and firstName in ('Researcher','U. L.')
      and (itemID = (select min(itemID) from items where libraryID = 3)
        or creatorID in (select creatorID from creators where firstName = 'Researcher' order by creatorID limit 100));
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

const cases = [
  ["all keys", {}, 250],
  ["one paper per tag", { group: "tags[].name", limit: 1 }, 252],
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
  ["one paper per author", { group: "creators[].fullName", limit: 1 }, 5000],
  ["title order", { sort: [{ field: "title", direction: "asc" }] }, 250],
  ["one paper per title", { group: "title", limit: 1 }, 250],
  ["absent author", { filter: 'creators.named("Lovelace")', limit: 1 }, 0],
  ["last author", { filter: 'creators.named("U. L. Ali")', limit: 1 }, 1],
  [
    "stored fields",
    { fields: ["date", "custom", "annotations[].position"] },
    250,
  ],
] as const satisfies readonly [string, Partial<DecodedQuery>, number][];

it.effect.each(cases)("returns the view and CSV for %s", ([, request, count]) =>
  Effect.gen(function* () {
    const tuning = yield* ItemQueryTuning;
    const view = {
      from: "items",
      fields: ["key"],
      limit: null,
      ...request,
    } as const;
    const check = Effect.gen(function* () {
      const reply = yield* answerView({ ...job, view }, {});
      expect(reply.view).toMatchObject({
        kind: "result",
        result: { returnedCount: count },
      });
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
      return { view: reply.view, csv };
    }).pipe(Effect.provideService(ItemQueryDatabase, { client: scenario.db }));
    const expected = yield* check.pipe(
      Effect.provideService(ItemQueryTuning, {
        ...tuning,
        memoryBytes: Infinity,
      }),
    );
    const memoryBytes = "formulas" in request ? 128 * 1024 : 0;
    const actual = yield* check.pipe(
      Effect.provideService(ItemQueryTuning, { ...tuning, memoryBytes }),
    );
    expect(actual).toEqual(expected);
  }),
);
