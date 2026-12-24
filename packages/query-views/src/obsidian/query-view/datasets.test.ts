import { describe, expect, it } from "vitest";

import { revisionAffectsRows, usesAffectRows } from "./datasets.ts";

describe("usesAffectRows", () => {
  it.each([
    ["items", true],
    ["annotations", false],
  ] as const)("answers %s as %s", (dataset, affected) => {
    expect(usesAffectRows(dataset)).toBe(affected);
  });
});

describe("revisionAffectsRows", () => {
  it.each([
    {
      revision: "database",
      dataset: "annotations",
      request: {},
      affected: true,
    },
    {
      revision: "library-scope",
      dataset: "annotations",
      request: {},
      affected: true,
    },
    {
      revision: "query-data",
      dataset: "items",
      request: {},
      affected: true,
    },
    {
      revision: "query-data",
      dataset: "annotations",
      request: {},
      affected: false,
    },
    {
      revision: "search-index",
      dataset: "items",
      request: { search: "fennel" },
      affected: true,
    },
    {
      revision: "search-index",
      dataset: "items",
      request: {},
      affected: false,
    },
    {
      revision: "citations",
      dataset: "items",
      request: { search: "cites:marsh2014Rivers" },
      affected: true,
    },
    {
      revision: "citations",
      dataset: "items",
      request: { sort: [{ field: "citingPaperCount", direction: "desc" }] },
      affected: true,
    },
    {
      revision: "citations",
      dataset: "items",
      request: { fields: ["title"] },
      affected: false,
    },
  ] as const)(
    "answers $revision for $dataset with the request $request as $affected",
    ({ revision, dataset, request, affected }) => {
      expect(revisionAffectsRows(revision, dataset, request)).toBe(affected);
    },
  );
});
