import { describe, expect, it } from "vitest";

import { parseQueryFile } from "./query-file.ts";
import { searchQueryFileText } from "./search-query-file.ts";

describe("searchQueryFileText", () => {
  it("writes one view with the words in search, each condition as a row, and the matches after the default fields", () => {
    const text = searchQueryFileText({
      from: "items",
      name: "memory",
      search: "memory OR attention",
      filter: 'creators.named("Posner") && match.colorName == "red"',
    });
    expect(text).toBe(`views:
  - type: table
    name: memory
    from: items
    search: memory OR attention
    filters:
      and:
        - creators.named("Posner")
        - match.colorName == "red"
    limit: 100
    order:
      - itemType
      - title
      - creators
      - date
      - dateModified
      - matches
`);
    expect(parseQueryFile(text).views[0]).toMatchObject({
      search: "memory OR attention",
      filters: {
        and: ['creators.named("Posner")', 'match.colorName == "red"'],
      },
      problems: [],
    });
  });
});
