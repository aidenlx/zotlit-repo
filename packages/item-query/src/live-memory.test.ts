import { Cause, Effect, Exit } from "effect";
import { expect, it } from "vitest";

import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import {
  collectQuery,
  consumeQuery,
  ItemQueryMemoryLimit,
  ITEMS,
} from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

const libraries = [BULK_LIBRARY];

it("streams every key when the sort exceeds the local memory budget", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 500);
  const { exit } = await runEffect(
    collectQuery(ITEMS, { libraries, fields: ["key"], limit: null }),
    {
      client: scenario.db,
      scheduler: new ItemQueryScheduler(),
      tuning: { memoryBytes: 65536 },
    },
  );
  expect(Exit.isSuccess(exit) && exit.value.rows).toHaveLength(500);
});

it("returns one paper per tag when the groups exceed the memory budget", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 500);
  scenario.sqlite.exec(`
    insert into tags(name) select key from items where libraryID = 3;
    insert into itemTags select itemID, tagID, 0 from items join tags on name = key where libraryID = 3;
  `);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries,
      fields: ["key"],
      group: "tags[].name",
      limit: 1,
    }),
    {
      client: scenario.db,
      scheduler: new ItemQueryScheduler(),
      tuning: { memoryBytes: 65536 },
    },
  );
  expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
    returnedCount: 502,
    truncated: true,
  });
  expect(
    Exit.isSuccess(exit) &&
      exit.value.groups?.every((group) => group.rows.length === 1),
  ).toBe(true);
});

it("keeps the word counts and drops each abstract's split list", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 250);
  scenario.sqlite
    .prepare("insert into itemDataValues(value) values (?)")
    .run(`${"word ".repeat(400)}end`);
  scenario.sqlite.exec(`
    insert into itemData select itemID, fieldID, (select max(valueID) from itemDataValues)
    from items, fieldsCombined where libraryID = 3 and fieldName = 'abstractNote' and custom = 0;
  `);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries,
      fields: ["formula.words"],
      filter: "abstractNote != null",
      formulas: { words: "abstractNote.split(/\\s+/).length" },
      limit: 250,
    }),
    { client: scenario.db },
  );
  expect(
    Exit.isSuccess(exit) &&
      exit.value.rows?.map((row) => row.values["formula.words"]),
  ).toEqual(Array<number>(250).fill(401));
});

it("reserves creator records retained by the projection chunk", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 250);
  scenario.sqlite.exec(`
    insert into creators(firstName, lastName, fieldMode) select 'Ada', key, 0 from items where libraryID = 3;
    insert into itemCreators select itemID, creatorID, 1, creatorID from items, creators
    where libraryID = 3 and firstName = 'Ada';
  `);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries,
      fields: ["creators"],
      filter: "creators.length >= 100",
      limit: 250,
    }),
    { client: scenario.db },
  );
  expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(
    ItemQueryMemoryLimit,
  );
});

it("keeps collected formulas charged across writes and releases streamed rows", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 20);
  const request = {
    libraries,
    fields: ["formula.text"],
    formulas: { text: "key.repeat(100)" },
    limit: 20,
  };
  const options = {
    client: scenario.db,
    tuning: { memoryBytes: 32768, hydrateChunkSize: 1 },
  };
  const collected = await runEffect(collectQuery(ITEMS, request), options);
  expect(
    Exit.isFailure(collected.exit) && Cause.squash(collected.exit.cause),
  ).toBeInstanceOf(ItemQueryMemoryLimit);
  let written = 0;
  const streamed = await runEffect(
    consumeQuery(ITEMS, request, () =>
      Effect.succeed({
        write: (rows) =>
          Effect.sync(() => {
            written += rows.length;
          }),
        end: Effect.sync(() => written),
      }),
    ),
    options,
  );
  expect(streamed.exit).toEqual(Exit.succeed(20));
});
