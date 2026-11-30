import { expect, it } from "vitest";

import { isoToSql } from "./sql-date.ts";

it.each([
  ["0000-02-29T00:00:00Z", "0000-02-29 00:00:00"],
  ["0099-12-31T23:59:59Z", "0099-12-31 23:59:59"],
  ["1900-02-29T00:00:00Z", null],
  ["2000-02-29T23:60:00Z", null],
  ["2000-02-29T23:59:60Z", null],
  ["2000-02-29T25:00:00Z", null],
])(
  "validates the calendar and the clock for UTC seconds in %s",
  (input, expected) => {
    expect(isoToSql(input, "Asia/Kathmandu")).toBe(expected);
  },
);
