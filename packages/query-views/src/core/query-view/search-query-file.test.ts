import { describe, expect, it } from "vitest";

import { parseQueryFile } from "./query-file.ts";
import { searchQueryFileText, topLevelParts } from "./search-query-file.ts";

describe("topLevelParts", () => {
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

  it("keeps an or and a not as one part", () => {
    expect(
      topLevelParts(
        '(itemType == "book" || itemType == "report") && !hasTag("x")',
      ),
    ).toEqual(['(itemType == "book" || itemType == "report")', '!hasTag("x")']);
    expect(topLevelParts('hasColor("red", "yellow")')).toEqual([
      'hasColor("red", "yellow")',
    ]);
  });
});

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

  it("writes no search and no filters for a part that the answer does not have", () => {
    const view = parseQueryFile(
      searchQueryFileText({
        from: "annotations",
        name: "Red",
        search: null,
        filter: null,
      }),
    ).views[0]!;
    expect(view).toMatchObject({ type: "annotations", problems: [] });
    expect(view).not.toHaveProperty("search");
    expect(view).not.toHaveProperty("filters");
    expect(view.order?.at(-1)).toBe("matches");
  });
});
