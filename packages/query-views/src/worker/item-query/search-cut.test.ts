import { expect, it } from "vitest";

import { parseSearch } from "@zotlit/shared/search-string";

import { searchCuts } from "./search-cut.ts";

const PASTED = "工作记忆训练对儿童注意力的影响研究";

it.each([
  [PASTED, "run"],
  [`"${PASTED}"`, "phrase"],
  [`${PASTED} "working memory"`, "run"],
  [
    '"one two three four five six seven eight nine ten eleven twelve 13"',
    "phrase",
  ],
  ["a-b-c-d-e-f-g-h-i-j-k-l-m", "run"],
])("names the long part of %s a %s", (search, cause) => {
  expect(
    searchCuts(
      { cut: true, longPhrase: true },
      parseSearch(search, []).terms.flat(),
    ).map((cut) => cut.cause),
  ).toEqual([cause]);
});
