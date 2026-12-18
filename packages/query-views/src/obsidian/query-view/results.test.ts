import type { QueryViewOutcome } from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import { checkQuery, ITEMS, nameDictionary } from "@zotlit/item-query";

import type {
  FormulaIssue,
  QueryViewFailure,
  ResultSnapshot,
} from "./results.ts";
import {
  failedSnapshot,
  firstRowsText,
  formulaIssuesFrom,
  formulaIssuesOf,
  readySnapshot,
  resultCause,
  resultCountText,
} from "./results.ts";

import { engineReply } from "#worker/item-query/render.ts";

const library = {
  state: "ready" as const,
  dbFileMissing: false,
};

const fault = (
  name: string,
  code: "unknown-function" | "reads-faulted-formula" = "unknown-function",
) => ({
  code,
  message:
    code === "reads-faulted-formula"
      ? `formula.${name} reads formula.year, which has a mistake.`
      : `In formula.${name}: nope is not a method of string.`,
  hint: code === "unknown-function" ? "Use slice." : "Correct formula.year.",
  severity: "error" as const,
  report: [],
  location: {
    argument: "formulas",
    path: name,
    span: { from: 6, to: 10 },
  },
  found: "nope",
  expected: [],
  suggestions: [],
});

const outcome = (
  faults: [string, ReturnType<typeof fault>][],
): QueryViewOutcome => ({
  kind: "failed",
  diagnostic: engineReply(
    checkQuery(
      ITEMS,
      {
        formulas: nameDictionary([["year", "date.nope()"]]),
        fields: ["formula.year"],
      },
      true,
    )!,
  ),
  formulaDiagnostics: nameDictionary(faults),
});

describe("resultCountText", () => {
  it("names loading, no result, a full result and a limited result", () => {
    expect(resultCountText("loading", null)).toBe("Loading…");
    expect(resultCountText("idle", null)).toBeNull();
    expect(
      resultCountText("ready", { count: 1, matched: 1, truncated: false }),
    ).toBe("1 result");
    expect(
      resultCountText("ready", { count: 2, matched: 12, truncated: true }),
    ).toBe("2 of 12 results");
  });
});

describe("firstRowsText", () => {
  it("says that a search looks only in the first rows of a view that shows its first rows", () => {
    const results = { count: 7208, overflowed: true as const };
    expect(firstRowsText(results, false)).toBe(
      "Only the first 7,208 results fit in this view. Add a filter or a limit to this query.",
    );
    expect(firstRowsText(results, true)).toBe(
      "Search looks only in the first 7,208 results. Add a filter to this query to search the rest.",
    );
    expect(firstRowsText({ count: 12 }, true)).toBeNull();
  });
});

describe("resultCause", () => {
  it.each([
    {
      fromList: true,
      sameRequest: false,
      listChangedWhileRunning: false,
      expected: "list-change",
    },
    {
      fromList: false,
      sameRequest: true,
      listChangedWhileRunning: true,
      expected: "list-change",
    },
    {
      fromList: false,
      sameRequest: true,
      listChangedWhileRunning: false,
      expected: "rerun",
    },
    {
      fromList: false,
      sameRequest: false,
      listChangedWhileRunning: true,
      expected: "new-request",
    },
  ] as const)(
    "answers $fromList/$sameRequest/$listChangedWhileRunning as $expected",
    ({ fromList, sameRequest, listChangedWhileRunning, expected }) => {
      expect(
        resultCause({ fromList, sameRequest, listChangedWhileRunning }),
      ).toBe(expected);
    },
  );
});

describe("formulaIssuesFrom", () => {
  it("places each Formula's own fault in its expression and keeps a dependent Formula's reason", () => {
    expect(
      formulaIssuesFrom(
        outcome([
          ["year", fault("year")],
          ["next", fault("next", "reads-faulted-formula")],
        ]),
        { year: "date.nope()", next: "formula.year + 1" },
        library,
      ),
    ).toEqual({
      year: {
        message: "In formula.year: nope is not a method of string. Use slice.",
        place: { text: "date.nope()", span: { from: 6, to: 10 } },
      },
      next: {
        message:
          "formula.next reads formula.year, which has a mistake. Correct formula.year.",
        place: { text: "formula.year + 1", span: { from: 6, to: 10 } },
      },
    });
  });

  it("keeps object-member Formula names as own issue entries", () => {
    const issues = formulaIssuesFrom(
      outcome([
        ["__proto__", fault("__proto__")],
        ["constructor", fault("constructor")],
      ]),
      { __proto__: "date.nope()", constructor: "title.nope()" },
      library,
    );

    expect(Object.entries(issues).map(([name]) => name)).toEqual([
      "__proto__",
      "constructor",
    ]);
    expect(Object.hasOwn(issues, "__proto__")).toBe(true);
    expect(issues.__proto__?.message).toContain("formula.__proto__");
  });
});

describe("readySnapshot", () => {
  it("counts the terms of the search as the engine read them, for the advice of a cut", () => {
    const term = (text: string) => ({ text, quoted: false, excluded: false });
    const snapshot = readySnapshot(
      {
        matchedCount: 0,
        truncated: false,
        warnings: [],
        search: {
          terms: [[term("memory"), term("attention")], [term("sampling")]],
          conditions: [],
          filter: "",
          rest: "memory attention OR sampling",
          hints: [],
          indexes: [
            {
              index: "units",
              state: { _tag: "Ready", updating: false },
              cut: true,
            },
          ],
        },
      },
      { rows: [], groups: [], count: 0, dropped: false },
      { rows: [], ranked: true, formulaIssues: nameDictionary() },
    );
    expect(snapshot).toMatchObject({
      searchTerms: 3,
      searchIndexes: [{ index: "units", cut: true }],
    });
  });
});

describe("formulaIssuesOf", () => {
  it("keeps the Formula marks from the result on screen while another run is held back", () => {
    const shown = nameDictionary([
      ["short", { message: "The shown run's Formula issue." }],
    ]);
    const heldBack = nameDictionary([
      ["short", { message: "The held-back run's Formula issue." }],
    ]);

    expect(
      formulaIssuesOf({
        results: {
          rows: [],
          count: 0,
          records: [],
          matched: 0,
          groups: [],
          truncated: false,
          ranked: false,
          warnings: [],
          searchIndexes: [],
          searchTerms: 0,
          formulaIssues: shown,
        },
        failure: {
          diagnostic: fault("short"),
          reader: "The later run is not on screen.",
          filterIssue: null,
          formulaIssues: heldBack,
        },
      }),
    ).toBe(shown);
  });
});

describe("a failed result snapshot", () => {
  const previous: ResultSnapshot = {
    rows: [
      {
        indexedKey: "ITEMAAAA",
        values: {
          title: "Ten simple rules",
          "formula.year": {
            kind: "error",
            code: "unparseable-text",
            message: 'number() cannot read "x" as a number.',
          },
        },
      },
    ],
    count: 1,
    records: [],
    matched: 1,
    groups: [],
    truncated: false,
    ranked: false,
    warnings: [
      {
        code: "never-true",
        message: "colorName == 1 is never true.",
        found: "",
      },
    ],
    searchIndexes: [],
    searchTerms: 0,
    formulaIssues: nameDictionary([
      ["short", { message: "First run." } satisfies FormulaIssue],
    ]),
  };
  const failure: QueryViewFailure = {
    diagnostic: fault("short"),
    reader: "The filter has an error.",
    filterIssue: {
      section: "view",
      path: [0],
      message: "colourName is not a field.",
      fault: { text: "colourName", span: { from: 0, to: 10 } },
    },
    formulaIssues: nameDictionary(),
  };

  it("keeps the rows, count, warnings, Error Values and Formula marks on a filter failure", () => {
    const failed = failedSnapshot(previous, true, failure);

    expect(failed).toEqual({
      phase: "failed",
      results: previous,
      failure,
    });
    expect(failed.results?.rows[0]?.values["formula.year"]).toMatchObject({
      kind: "error",
      code: "unparseable-text",
    });
    expect(formulaIssuesOf(failed)).toEqual({
      short: { message: "First run." },
    });
  });

  it("clears rows when a new dataset's filter fails", () => {
    expect(failedSnapshot(previous, false, failure)).toEqual({
      phase: "failed",
      results: null,
      failure,
    });
  });
});
