import { Cause, Effect, Exit } from "effect";
import { expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryStopped } from "@zotlit/db/item-query";

import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type { QueryStop } from "./index.ts";
import {
  collectQuery,
  deadlineStop,
  ItemQueryMemoryLimit,
  ItemQueryStop,
  ItemQueryTimeLimit,
  ITEMS,
} from "./index.ts";

async function query(
  filter: string | undefined,
  stop: (() => QueryStop) | undefined,
  options: RunOptions = {},
) {
  using scenario = openScenarioDatabase(connectClient);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["key"],
      sort: [{ field: "key", direction: "asc" }],
      filter,
      limit: null,
    }).pipe(Effect.provideService(ItemQueryStop, stop)),
    { ...options, client: scenario.db },
  );
  return exit;
}

function failure(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) throw new Error("The query did not end.");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw new Error(String(exit.cause));
  return error.value;
}

function ticking(): () => number {
  let now = 0;
  return () => now++;
}

it("stops a query in the evaluator at its deadline, and says the time of the host", async () => {
  const stopped = failure(
    await query('title.repeat(200).split("").sort().length < 0', () =>
      deadlineStop(1_000, ticking()),
    ),
  );
  expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
  expect((stopped as Error).message).toContain("within 1 s");
});

it("stops a query after a statement at its deadline", async () => {
  let statements = 0;
  const stopped = failure(
    await query(undefined, () => ({
      limitMs: 2_000,
      charge: () => {},
      afterStatement: Effect.suspend(() =>
        ++statements > 2 ? Effect.fail(ItemQueryStopped.make({})) : Effect.void,
      ),
    })),
  );
  expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
  expect(statements).toBe(3);
});

it("stops a query at the first statement past its deadline when the evaluator has no work", async () => {
  let reads = 0;
  const stopped = failure(
    await query(undefined, () =>
      deadlineStop(1_000, () => (reads++ === 0 ? 0 : 2_000)),
    ),
  );
  expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
  expect(reads).toBe(2);
});

it("compares texts with long runs of marks before its deadline", async () => {
  const marks = `key.replace(/.+/, "\u{300}\u{316}").repeat(10000).repeat(2)`;
  const ended = await query(`("A" + ${marks}) > ("a" + ${marks})`, () =>
    deadlineStop(2_000),
  );
  const rows = (exit: typeof ended) =>
    Exit.isSuccess(exit) ? exit.value.rows : String(exit);
  expect(rows(ended)).toEqual(rows(await query(undefined, undefined)));
});

const LONG_RUNS: readonly [kind: string, filter: string][] = [
  [
    "fold() of Tibetan vowel signs",
    'key.replace(/.+/, "\u{f73}").repeat(10000).repeat(20).fold().length > 0',
  ],
  [
    "fold() of Hebrew accents of two classes",
    'key.replace(/.+/, "\u{591}\u{5a0}").repeat(10000).repeat(20).fold().length > 0',
  ],
  [
    "icontains on Hebrew accents of two classes",
    'key.replace(/.+/, "\u{591}\u{5a0}").repeat(10000).repeat(20).icontains("x") == false',
  ],
  [
    "fold() of halfwidth voiced sound marks and accents",
    'key.replace(/.+/, "\u{ff9e}\u{5a0}").repeat(10000).repeat(20).fold().length > 0',
  ],
  [
    "fold() of U+16D68",
    'key.replace(/.+/, "\u{16d68}").repeat(10000).repeat(40).fold().length > 0',
  ],
];

it.each(LONG_RUNS)(
  "ends a query with %s before its deadline",
  async (_kind, filter) => {
    const ended = await query(filter, () => deadlineStop(2_000));
    const all = await query(undefined, undefined);
    expect(Exit.isSuccess(ended), String(ended)).toBe(true);
    expect(Exit.isSuccess(ended) && ended.value.rows).toEqual(
      Exit.isSuccess(all) && all.value.rows,
    );
  },
);

it("gives the rows of a query that ends before its deadline", async () => {
  const filter = 'title.contains("a") || tags.contains("to-read")';
  const ended = await query(filter, () => deadlineStop(60_000));
  expect(Exit.isSuccess(ended), String(ended)).toBe(true);
  expect(ended).toEqual(await query(filter, undefined));
});

it("can cancel between two rows of one scan page", async () => {
  let charged = false;
  const stopped = failure(
    await query('key.lower() == "x"', () => ({
      limitMs: 2000,
      charge: () => {
        charged = true;
      },
      afterStatement: Effect.void,
      betweenRows: () =>
        charged
          ? Effect.fail(ItemQueryTimeLimit.make({ limitMs: 2000 }))
          : undefined,
    })),
  );
  expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
});

it("stops a short query before flat copies 1,100,000 elements", async () => {
  const stopped = failure(
    await query(
      'key.slice(0,1).repeat(110).split("").map(value.repeat(10000).split("")).flat().length > 0',
      () => deadlineStop(30_000),
    ),
  );
  expect(stopped).toBeInstanceOf(ItemQueryMemoryLimit);
});

it.each([undefined, 32768])(
  "stops in memory or disk sorting with a typed memory failure (disk budget %s)",
  async (budgetBytes) => {
    const exit = await query("key.repeat(1000).length > 0", undefined, {
      budgetBytes,
      tuning: { memoryBytes: 1024 },
    });
    expect(failure(exit)).toBeInstanceOf(ItemQueryMemoryLimit);
  },
);

it("charges distinct groups even with one result per group", async () => {
  using scenario = openScenarioDatabase(connectClient);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["key"],
      group: "title",
      sort: [{ field: "key", direction: "asc" }],
      limit: 1,
    }),
    { client: scenario.db, tuning: { memoryBytes: 1800, hydrateChunkSize: 1 } },
  );
  expect(failure(exit)).toBeInstanceOf(ItemQueryMemoryLimit);
});
