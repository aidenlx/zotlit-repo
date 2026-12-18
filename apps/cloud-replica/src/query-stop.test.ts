import { Effect, Exit } from "effect";
import { expect, it } from "vitest";

import {
  INVOCATION_WORK_LIMIT,
  QUERY_WORK_LIMIT,
  QUERY_PAUSE_STATEMENTS,
} from "#limits.ts";
import { objectQueryStop } from "#query-stop.ts";

async function statementsBeforeStop(
  stop: ReturnType<typeof objectQueryStop>,
  count: number,
): Promise<number> {
  let statements = 0;
  const exit = await Effect.runPromiseExit(
    Effect.forEach(
      Array.from({ length: count }),
      () =>
        Effect.andThen(
          stop.afterStatement,
          Effect.sync(() => {
            statements++;
          }),
        ),
      { concurrency: 1, discard: true },
    ),
  );
  return Exit.isSuccess(exit) ? count : statements;
}

it("lets a call in at the first pause, and stops there when that call cancelled the read", async () => {
  let cancelled = false;
  const stop = objectQueryStop(() => cancelled);
  setTimeout(() => {
    cancelled = true;
  }, 0);
  expect(await statementsBeforeStop(stop, 3 * QUERY_PAUSE_STATEMENTS)).toBe(
    QUERY_PAUSE_STATEMENTS - 1,
  );
});

it("does not stop between two pauses", async () => {
  let cancelled = false;
  const stop = objectQueryStop(() => cancelled);
  expect(await statementsBeforeStop(stop, QUERY_PAUSE_STATEMENTS)).toBe(
    QUERY_PAUSE_STATEMENTS,
  );
  cancelled = true;
  expect(await statementsBeforeStop(stop, QUERY_PAUSE_STATEMENTS - 1)).toBe(
    QUERY_PAUSE_STATEMENTS - 1,
  );
  expect(await statementsBeforeStop(stop, 1)).toBe(0);
});

it("stops the evaluator when it passes the work limit, with no cancel", () => {
  const stop = objectQueryStop(() => false);
  stop.charge(QUERY_WORK_LIMIT);
  expect(() => stop.charge(1)).toThrow();
});

it("renews the step limit only after a pause and keeps the invocation limit", async () => {
  const stop = objectQueryStop(() => false);
  let remaining = INVOCATION_WORK_LIMIT;
  while (remaining >= QUERY_WORK_LIMIT) {
    stop.charge(QUERY_WORK_LIMIT);
    remaining -= QUERY_WORK_LIMIT;
    await statementsBeforeStop(stop, 1);
  }
  stop.charge(remaining);
  expect(() => stop.charge(1)).toThrow();
});

it("keeps counting across statements before the pause", async () => {
  const stop = objectQueryStop(() => false);
  stop.charge(QUERY_WORK_LIMIT / 2 - 1);
  await statementsBeforeStop(stop, QUERY_PAUSE_STATEMENTS - 1);
  expect(() => stop.charge(QUERY_WORK_LIMIT / 2 + 2)).toThrow();
});

it("checks for a cancel after one statement that used half the allowance", async () => {
  const stop = objectQueryStop(() => true);
  stop.charge(QUERY_WORK_LIMIT / 2);
  expect(await statementsBeforeStop(stop, 1)).toBe(0);
});
