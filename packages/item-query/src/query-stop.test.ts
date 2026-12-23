import { Cause, Effect, Exit } from "effect";
import { expect, it, vi } from "vitest";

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
import { valueLimits } from "./value-limits.ts";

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

it.each([
  'tags.contains("to-read")',
  'tags.contains("to-read") && tags.contains("methods")',
  'attachments.filter(value.contentType == "application/pdf").length > 0',
])(
  "stops at its deadline after each statement that reads the candidates of %s",
  async (filter) => {
    const run = async (last: number) => {
      const reads: string[] = [];
      const exit = await query(
        filter,
        () => ({
          limitMs: 2_000,
          charge: () => {},
          afterStatement: Effect.suspend(() =>
            reads.length === last
              ? Effect.fail(ItemQueryStopped.make({}))
              : Effect.void,
          ),
        }),
        {
          onEvent: (event) => {
            if (
              event.type === "statement" &&
              (reads.length > 0 ||
                event.statement.reader.endsWith("candidate-set"))
            )
              reads.push(event.statement.reader);
          },
        },
      );
      return { exit, reads };
    };
    const complete = await run(Infinity);
    expect(Exit.isSuccess(complete.exit), String(complete.exit)).toBe(true);
    const candidateReads = complete.reads.filter((reader) =>
      reader.endsWith("candidate-set"),
    ).length;
    expect(candidateReads).toBeGreaterThan(0);
    for (let last = 1; last <= candidateReads; last++) {
      const stopped = await run(last);
      expect(failure(stopped.exit)).toBeInstanceOf(ItemQueryTimeLimit);
      expect(stopped.reads).toHaveLength(last);
    }
  },
);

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

it("gives the rows of a query that ends before its deadline", async () => {
  const filter = 'title.contains("a") || tags.contains("to-read")';
  const ended = await query(filter, () => deadlineStop(60_000, () => 0));
  expect(Exit.isSuccess(ended), String(ended)).toBe(true);
  expect(ended).toEqual(await query(filter, undefined));
});

it.each([undefined, "itemType"])(
  "stops a disk sort at each write past its deadline, and then gives the rows of the sort in memory (group %s)",
  async (group) => {
    using scenario = openScenarioDatabase(connectClient);
    const { db } = scenario;
    let writes = 0;
    const run = db.run.bind(db);
    vi.spyOn(db, "run").mockImplementation((statement) => {
      writes++;
      return run(statement);
    });
    const sorted = async (
      budgetBytes?: number,
      limitMs = Number.MAX_SAFE_INTEGER,
    ) => {
      writes = 0;
      const { exit } = await runEffect(
        collectQuery(ITEMS, {
          libraries: [SCENARIO_LIBRARIES.personal],
          fields: ["key"],
          sort: [{ field: "title", direction: "desc" }],
          group,
          limit: null,
        }).pipe(
          Effect.provideService(ItemQueryStop, () =>
            deadlineStop(limitMs, () => writes * 1_000),
          ),
        ),
        { client: db, budgetBytes },
      );
      return exit;
    };
    const inMemory = await sorted();
    expect(Exit.isSuccess(inMemory), String(inMemory)).toBe(true);
    expect(await sorted(1_024)).toEqual(inMemory);

    const cleanup = group === undefined ? 1 : 2;
    const sortWrites = writes - cleanup;
    expect(sortWrites).toBeGreaterThan(10);
    for (let write = 0; write < sortWrites; write++) {
      const stopped = failure(await sorted(1_024, write * 1_000));
      expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
      expect(
        db.get(
          group === undefined
            ? "select count(*) as n from temp.query_rows"
            : "select (select count(*) from temp.query_rows) + (select count(*) from temp.query_groups) as n",
        ),
      ).toEqual({ n: 0 });
    }
    expect(await sorted(1_024)).toEqual(inMemory);
  },
);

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
      () => deadlineStop(30_000, () => 0),
    ),
  );
  expect(stopped).toBeInstanceOf(ItemQueryMemoryLimit);
});

it.each([undefined, 32768])(
  "stops in memory or disk sorting with a typed memory failure (disk budget %s)",
  async (budgetBytes) => {
    const exit = await query("key.repeat(1000).length > 0", undefined, {
      budgetBytes,
      tuning: { valueLimits: valueLimits(1000, 1024) },
    });
    expect(failure(exit)).toBeInstanceOf(ItemQueryMemoryLimit);
  },
);
