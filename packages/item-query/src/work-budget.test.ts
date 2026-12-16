import { Cause, Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import {
  collectQuery,
  ItemQueryBudgetExceeded,
  ItemQueryWorkLimit,
  ITEMS,
} from "./index.ts";

const LIMIT = 5_000;

async function query(
  filter: string,
  workLimit: number | undefined,
  { limit = 1, ...options }: RunOptions & { limit?: number | null } = {},
) {
  using scenario = openScenarioDatabase(connectClient);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["key"],
      sort: [{ field: "key", direction: "asc" }],
      filter,
      limit,
    }).pipe(Effect.provideService(ItemQueryWorkLimit, workLimit)),
    { client: scenario.db, ...options },
  );
  return exit;
}

function failure(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) throw new Error("The query did not fail.");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw new Error(String(exit.cause));
  return error.value;
}

const HEAVY: readonly [kind: string, filter: string][] = [
  ["steps of map", 'title.repeat(50).split("").map(value + "x").length < 0'],
  [
    "steps of reduce",
    'title.repeat(50).split("").reduce(acc + value, "").length < 0',
  ],
  ["comparisons of sort", 'title.repeat(200).split("").sort().length < 0'],
  [
    "comparisons of unique",
    'title.repeat(50).split("").map(index).unique().length < 0',
  ],
  ["texts that repeat makes", 'title.repeat(2000).lower().contains("zzzz")'],
  ["characters of matches", "/zz+q/.matches(title.repeat(2000))"],
  [
    "characters of replace",
    'title.repeat(2000).replace(/(\\w+)\\s/g, "$1").length < 0',
  ],
  ["characters of split", "title.repeat(2000).split(/\\s+/).length < 0"],
];

describe("a query that does more work than its limit", () => {
  it.each(HEAVY)(
    "stops at the limit of %s, and runs to its end with no limit",
    async (_kind, filter) => {
      const stopped = failure(await query(filter, LIMIT));
      expect(stopped).toBeInstanceOf(ItemQueryBudgetExceeded);
      expect(stopped).toMatchObject({ limit: LIMIT });
      expect((stopped as Error).message).toContain("5,000 work units");
      const ended = await query(filter, undefined);
      expect(Exit.isSuccess(ended), String(ended)).toBe(true);
    },
  );

  it("stops at the limit while it sorts every match on disk", async () => {
    const filter = 'title.repeat(50).split("").map(value + "x").length >= 0';
    const stopped = failure(
      await query(filter, LIMIT, { limit: null, budgetBytes: 32_768 }),
    );
    expect(stopped).toBeInstanceOf(ItemQueryBudgetExceeded);
  });
});

it("gives an ordinary query the same rows under the limit", async () => {
  const filter =
    '/^the /i.matches(title) || title.replace(/\\s+/g, " ").contains("a") || tags.contains("to-read")';
  const limited = await query(filter, 10_000_000, { limit: null });
  const unlimited = await query(filter, undefined, { limit: null });
  expect(Exit.isSuccess(limited)).toBe(true);
  expect(limited).toEqual(unlimited);
});
