import { expect, it } from "vitest";

import { backoffSeconds, retryAfterSeconds } from "./retry-delay.ts";

it.each([
  ["0", 10],
  ["9", 10],
  ["10", 10],
  ["11", 11],
  ["3600", 3600],
  ["-1", undefined],
  ["0.5", undefined],
  ["", undefined],
  ["9".repeat(30), undefined],
] as const)(
  "decodes a delay of %s seconds for either header",
  (value, seconds) => {
    expect(backoffSeconds({ backoff: value })).toBe(seconds);
    expect(retryAfterSeconds({ "retry-after": value })).toBe(seconds);
  },
);
