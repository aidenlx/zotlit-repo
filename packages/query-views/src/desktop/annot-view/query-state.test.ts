import type { FormulaIssue } from "#obsidian/query-view/results.ts";
import { describe, expect, it } from "vitest";

import { nameDictionary } from "@zotlit/item-query";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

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
        search: null,
        citations: null,
        formulaIssues: nameDictionary<FormulaIssue>(),
      }
    : null,
});

describe("annotationQueryState", () => {
  it("gives the reader-safe detail of a failure when no results can show", () => {
    expect(annotationQueryState(null, failed(false, false))).toEqual({
      queryProblem: {
        message: anyOf(String),
        detail: "The Zotero database is busy.",
      },
      filterError: false,
    });
  });

  it("gives no detail of a query failure while Zotero is unreadable", () => {
    expect(annotationQueryState({}, failed(false, false))).toEqual({
      queryProblem: {
        message: anyOf(String),
        detail: "",
      },
      filterError: false,
    });
  });

  it("names the Resource Pack when Zotero is unreadable because of it", () => {
    const pack = { kind: "pack-damaged" } as const;
    const { queryProblem } = annotationQueryState(
      { pack },
      failed(false, false),
    );
    expect(queryProblem?.message).toBe(packStatusSentence("core", pack));
  });

  it("keeps the last results and marks a filter error", () => {
    expect(annotationQueryState(null, failed(true, true))).toEqual({
      queryProblem: null,
      filterError: true,
    });
  });
});
