import { Effect, Exit } from "effect";
import { expect, it } from "vitest";

import {
  ENGINE_QUERY_LIMIT_MS,
  QUERY_READ_SHARE,
  QUERY_WORK_LIMIT,
  QUERY_YIELD_STATEMENTS,
  workLeftAfter,
} from "#limits.ts";
import { objectQueryStop } from "#query-stop.ts";

const EVALUATOR_CLOUDFLARE_CPU_MS =
  ENGINE_QUERY_LIMIT_MS * (1 - QUERY_READ_SHARE);

async function statements(
  stop: ReturnType<typeof objectQueryStop>,
  count: number,
): Promise<Exit.Exit<void, unknown>> {
  let exit: Exit.Exit<void, unknown> = Exit.void;
  for (let at = 0; at < count && Exit.isSuccess(exit); at++)
    exit = await Effect.runPromiseExit(stop.afterStatement);
  return exit;
}

it("gives the evaluator less work the longer the query ran, and none after its share of the engine call", () => {
  expect(workLeftAfter(0)).toBe(QUERY_WORK_LIMIT);
  expect(workLeftAfter(EVALUATOR_CLOUDFLARE_CPU_MS / 2)).toBeLessThan(
    QUERY_WORK_LIMIT,
  );
  expect(workLeftAfter(EVALUATOR_CLOUDFLARE_CPU_MS)).toBe(0);
  expect(workLeftAfter(ENGINE_QUERY_LIMIT_MS)).toBe(0);
});

it("stops the evaluator after a yield at the work that is left of the elapsed time", async () => {
  let elapsed = 0;
  const stop = objectQueryStop(
    { elapsedMs: () => elapsed, stopped: () => false },
    20_000,
  );
  stop.charge(QUERY_WORK_LIMIT / 2);
  elapsed = (EVALUATOR_CLOUDFLARE_CPU_MS * 3) / 4;
  expect(Exit.isSuccess(await statements(stop, QUERY_YIELD_STATEMENTS))).toBe(
    true,
  );
  expect(() => stop.charge(workLeftAfter(elapsed) + 1)).toThrow();
});

it("stops at the first yield after the flag is set, and not between two yields", async () => {
  let stopped = false;
  const stop = objectQueryStop(
    { elapsedMs: () => 0, stopped: () => stopped },
    20_000,
  );
  expect(Exit.isSuccess(await statements(stop, QUERY_YIELD_STATEMENTS))).toBe(
    true,
  );
  stopped = true;
  expect(
    Exit.isSuccess(await statements(stop, QUERY_YIELD_STATEMENTS - 1)),
  ).toBe(true);
  expect(Exit.isFailure(await statements(stop, 1))).toBe(true);
});
