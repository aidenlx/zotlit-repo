import { expect, it } from "vitest";

import type { StoredCell } from "./baseline.ts";
import { budgetLine, floorReport } from "./report.ts";

const base = { commit: "new", digest: "new reader" };
const stored = (count: number, digest: string): StoredCell => ({
  commit: "old",
  digest,
  budgets: {},
  runs: Array.from({ length: count }, () => ({
    measured: "2026-12-31",
    visits: [],
  })),
});

it.each([
  ["without a stored run", undefined, "not judged: no stored run"],
  ["with one stored run", stored(1, "new reader"), "not judged: 1 stored run"],
  [
    "with the runs of an older reader",
    stored(3, "old reader"),
    "the baseline is of old, the reader changed since: store a new one",
  ],
  ["with three runs", stored(3, "new reader"), "Budget from 3 stored runs"],
])("says what the budget rests on %s", (_, cell, line) => {
  expect(budgetLine(cell, base)).toContain(line);
});

it.each([
  [2, "| 2 | not known |"],
  [3, "| 3 | 2 ms (2 to 2) |"],
])("gives a floor from %i stored runs as %s", (count, floor) => {
  const samples = { scrollGapDown: [17, 17, 17, 17] };
  const run = {
    measured: "2026-12-31",
    visits: (["base", "new", "new", "base"] as const).map((side) => ({
      side,
      samples,
    })),
  };
  const report = floorReport({
    device: "ipad",
    model: "iPad",
    os: "27",
    webView: "27",
    loopMs: 100,
    cells: {
      "scroll/text/0": {
        ...stored(0, "reader"),
        runs: Array.from({ length: count }, () => run),
      },
    },
  });
  expect(report).toContain(floor);
});
