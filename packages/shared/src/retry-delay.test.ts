import { expect, expectTypeOf, it } from "vitest";

import type { retryAt, sleepForRetry } from "./retry-delay.ts";
import { backoffMs, retryAfterMs } from "./retry-delay.ts";

it.each([
  ["0", 10_000],
  ["9", 10_000],
  ["10", 10_000],
  ["11", 11_000],
  ["3600", 3_600_000],
  ["-1", undefined],
  ["0.5", undefined],
  ["", undefined],
  ["9".repeat(30), undefined],
] as const)("decodes a delay of %s seconds for either header", (value, ms) => {
  expect(backoffMs({ backoff: value })).toBe(ms);
  expect(retryAfterMs({ "retry-after": value })).toBe(ms);
});

it("rejects raw milliseconds at the retry sleep and deadline", () => {
  expectTypeOf<number>().not.toExtend<Parameters<typeof sleepForRetry>[0]>();
  expectTypeOf<number>().not.toExtend<Parameters<typeof retryAt>[1]>();
});
