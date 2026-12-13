import { Cause, Exit } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import type { ItemQueryRequest, QueryDataset, QueryResult } from "./index.ts";
import { collectQuery, ITEMS } from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

const { personal, group } = SCENARIO_LIBRARIES;

const databases = new DisposableStack();
let scenario: ScenarioDatabase<NodeDatabaseClient>;

beforeAll(() => {
  scenario = databases.use(openScenarioDatabase(connectClient));
});

afterAll(() => {
  databases.dispose();
});

async function outcome(
  request: ItemQueryRequest,
  options: {
    dataset?: QueryDataset;
    database?: ScenarioDatabase<NodeDatabaseClient>;
  } = {},
) {
  const { dataset = ITEMS, database = scenario } = options;
  return runEffect(collectQuery(dataset, request), {
    client: database.db,
    scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
  });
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
  options?: Parameters<typeof outcome>[1],
): Promise<QueryResult> {
  const { exit } = await outcome(request, options);
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}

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
