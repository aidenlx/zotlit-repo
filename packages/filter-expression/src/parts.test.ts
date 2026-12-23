import { expect, it } from "vitest";

import { topLevelParts } from "./index.ts";

it("splits the top-level and of a filter, and keeps the text of each part as it is written", () => {
  expect(
    topLevelParts(
      'creators.named("Posner") && hasTag("To-Read", "to-read") && (date.year >= 2015 && date.year <= 2019) && match.colorName == "red"',
    ),
  ).toEqual([
    'creators.named("Posner")',
    'hasTag("To-Read", "to-read")',
    "(date.year >= 2015 && date.year <= 2019)",
    'match.colorName == "red"',
  ]);
});
