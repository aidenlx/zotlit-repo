import type { FormulaIssue } from "#obsidian/query-view/results.ts";
import { describe, expect, it } from "vitest";

import { nameDictionary } from "@zotlit/item-query";

import { annotationQueryState } from "./query-state.ts";

const failed = (keptResults: boolean, filterIssue: boolean) => ({
  phase: "failed" as const,
  failure: {
    diagnostic: {
      code: "source-unavailable" as const,
      message: "The Zotero database is busy.",
      hint: "Try again.",
      severity: "error" as const,
      report: [],
      found: "",
      expected: [],
      suggestions: [],
    },
    reader: "The Zotero database is busy.",
    filterIssue: filterIssue
      ? { section: "view" as const, path: [0], message: "Unknown field." }
      : null,
    formulaIssues: nameDictionary<FormulaIssue>(),
  },
  results: keptResults
    ? {
        rows: [],
        count: 2,
        records: [],
        matched: 2,
        groups: [],
        truncated: false,
        ranked: false,
        warnings: [],
        searchIndexes: [],
        searchTerms: 0,
        formulaIssues: nameDictionary<FormulaIssue>(),
      }
    : null,
});

describe("annotationQueryState", () => {
  it("uses the sidebar failure copy and the reader-safe detail when no results can show", () => {
    expect(annotationQueryState(false, failed(false, false))).toMatchObject({
      queryProblem: { detail: "The Zotero database is busy." },
      filterError: false,
    });
  });

  it("uses the Zotero unreadable copy without exposing a query failure", () => {
    expect(annotationQueryState(true, failed(false, false))).toMatchObject({
      queryProblem: { detail: "" },
      filterError: false,
    });
  });

  it("keeps the last results and marks a filter error", () => {
    expect(annotationQueryState(false, failed(true, true))).toEqual({
      queryProblem: null,
      filterError: true,
    });
  });
});
