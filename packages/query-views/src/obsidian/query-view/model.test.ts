import type {
  QueryViewOutcome,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it } from "vitest";

import { nameDictionary } from "@zotlit/item-query";
import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";

import {
  defaultsOf,
  groupsOf,
  holdQueryViewModel,
  makeQueryViewModel,
  matchedOf,
  phaseOf,
  queryStateHandle,
  rankedOf,
  recordsOf,
  resultsOf,
  shownFile,
  shownView,
  warningsOf,
} from "./model.ts";
import {
  formulaIssuesFrom,
  formulaIssuesOf,
  readySnapshot,
} from "./results.ts";
import { layoutRows } from "./rows.ts";
import type { QueryViewState } from "./view.tsx";
import { bodyShows } from "./view.tsx";

import { parseQueryFile } from "#core/query-view/query-file.ts";

const READERS = {
  shownFile,
  shownView,
  defaultsOf,
  bodyShows,
  formulaIssuesOf,
  rankedOf,
  groupsOf,
  warningsOf,
  phaseOf,
  resultsOf,
  recordsOf,
  matchedOf,
};

const rows: QueryViewRow[] = ["ITEMAAAA", "ITEMBBBB"].map((indexedKey) => ({
  indexedKey,
  values: { title: indexedKey, itemType: "book" },
}));

type Answer = Extract<QueryViewOutcome, { kind: "result" }>["result"];

const answer = (
  formulaDiagnostics?: Answer["formulaDiagnostics"],
): QueryViewOutcome & { kind: "result" } => ({
  kind: "result",
  result: {
    libraries: [{ type: "personal" }],
    query: { filter: null, fields: [], sort: [], limit: 2 },
    returnedCount: rows.length,
    matchedCount: 12,
    truncated: true,
    warnings: [],
    rows,
    ...(formulaDiagnostics && { formulaDiagnostics }),
  },
});

const mistake: NonNullable<Answer["formulaDiagnostics"]>[string] = {
  code: "unknown-function",
  message: "In formula.year: nope is not a method of string.",
  hint: "Use slice.",
  severity: "error",
  report: [],
  found: "nope",
  expected: [],
  suggestions: [],
};

function loadingView(text: string) {
  const registry = makeAtomRegistry();
  const model = makeQueryViewModel();
  holdQueryViewModel(registry, model);
  const state = queryStateHandle(registry, model);
  const file = parseQueryFile(text);
  const view = file.views[0]!;
  state.setState({ file, view, phase: "loading" });
  const notified = new Set<string>();
  for (const [name, reader] of Object.entries(READERS))
    registry.subscribe(
      Atom.map(model.state, reader as (s: QueryViewState) => unknown),
      () => notified.add(name),
    );
  return {
    land: (outcome = answer()) => {
      notified.clear();
      state.setState({
        phase: "ready",
        results: readySnapshot(
          outcome.result,
          { ...layoutRows(rows, view), dropped: false },
          {
            rows,
            ranked: false,
            formulaIssues: formulaIssuesFrom(outcome, undefined, {
              state: "ready",
              dbFileMissing: false,
            }),
          },
        ),
        failure: null,
      });
      return [...notified].toSorted();
    },
  };
}

const TABLE = "views:\n  - name: Items\n    type: table\n    from: items\n";

describe("the readers of a Query View's state", () => {
  it("a landed result with no mistake, warning or group notifies only the readers of the phase and the rows", () => {
    const view = loadingView(TABLE);
    expect(view.land()).toEqual([
      "matchedOf",
      "phaseOf",
      "recordsOf",
      "resultsOf",
    ]);
  });

  it("a rerun that lands the same result notifies only the readers of the rows", () => {
    const view = loadingView(TABLE);
    view.land();
    expect(view.land()).toEqual(["recordsOf", "resultsOf"]);
  });

  it("a result with a formula mistake or groups also notifies their readers", () => {
    const view = loadingView(
      `${TABLE}    groupBy:\n      property: itemType\n`,
    );
    expect(view.land(answer(nameDictionary([["year", mistake]])))).toEqual([
      "formulaIssuesOf",
      "groupsOf",
      "matchedOf",
      "phaseOf",
      "recordsOf",
      "resultsOf",
    ]);
  });
});
