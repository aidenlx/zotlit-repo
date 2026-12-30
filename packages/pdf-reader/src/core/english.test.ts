import { expect, it } from "vitest";

import { englishT } from "#/core/english.ts";

it.each([
  ["pdf_reader_find_count", { current: 1, total: 1 }, "1 of 1 match"],
  ["pdf_reader_find_count", { current: 3, total: 12 }, "3 of 12 matches"],
  [
    "pdf_reader_find_count_capped",
    { current: 1, total: 1000 },
    "1 of more than 1000 matches",
  ],
] as const)("%s of %o is %s", (key, vars, text) => {
  expect(englishT(key, vars)).toBe(text);
});
