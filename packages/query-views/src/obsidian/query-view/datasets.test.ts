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
    ["database", "annotations", true],
    ["library-scope", "annotations", true],
    ["query-data", "items", true],
    ["query-data", "annotations", false],
  ] as const)("answers %s for %s as %s", (revision, dataset, affected) => {
    expect(revisionAffectsRows(revision, dataset)).toBe(affected);
  });
});
