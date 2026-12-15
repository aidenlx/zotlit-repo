import { describe, expect, it } from "vitest";

import { revisionAffectsRows, usesAffectRows } from "./datasets.ts";

describe("usesAffectRows", () => {
  it.each([
    ["items", true],
    ["annotations", false],
    ["attachments", false],
    [undefined, false],
  ] as const)("answers %s as %s", (dataset, affected) => {
    expect(usesAffectRows(dataset)).toBe(affected);
  });
});

describe("revisionAffectsRows", () => {
  it.each([
    {
      revision: "database",
      dataset: "annotations",
      search: undefined,
      affected: true,
    },
    {
      revision: "library-scope",
      dataset: "annotations",
      search: undefined,
      affected: true,
    },
    {
      revision: "query-data",
      dataset: "items",
      search: undefined,
      affected: true,
    },
    {
      revision: "query-data",
      dataset: "annotations",
      search: undefined,
      affected: false,
    },
    {
      revision: "search-index",
      dataset: "items",
      search: "fennel",
      affected: true,
    },
    {
      revision: "search-index",
      dataset: "annotations",
      search: "fennel",
      affected: true,
    },
    {
      revision: "search-index",
      dataset: "items",
      search: undefined,
      affected: false,
    },
  ] as const)(
    "answers $revision for $dataset with the search $search as $affected",
    ({ revision, dataset, search, affected }) => {
      expect(revisionAffectsRows(revision, dataset, search)).toBe(affected);
    },
  );
});
