import { expect, it } from "vitest";

import { englishForm } from "#/core/english.ts";

const COUNT = {
  count: "total",
  one: "{current} of {total} match",
  other: "{current} of {total} matches",
};

it.each([
  [COUNT, { current: 1, total: 1 }, "1 of 1 match"],
  [COUNT, { current: 3, total: 12 }, "3 of 12 matches"],
  ["{current} of {total}", { current: 1 }, "1 of {total}"],
])("%o with %o is %s", (text, vars, shown) => {
  expect(englishForm(text, vars)).toBe(shown);
});
