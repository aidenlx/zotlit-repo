import { expect, it } from "vitest";

import type { StoredCell } from "./baseline.ts";
import { boundsOf } from "./baseline.ts";
import { budgetLine, floorReport, reportOf } from "./report.ts";
import type { Visit } from "./verdict.ts";
import { judge } from "./verdict.ts";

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

it("explains why the budget for a shorter flick is skipped", () => {
  const cell = { ...stored(3, "new reader"), travelPx: 360 };
  expect(budgetLine(cell, base, 540)).toContain(
    "not judged: stored stroke travel was 360 px. This run uses 540 px",
  );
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

const reportOfPhone = (
  load: Visit["load"],
  more: readonly (readonly number[])[] = [],
) => {
  const visits = (["base", "new", "new", "base"] as const).map(
    (side, index): Visit => ({
      side,
      samples: {
        scrollGapDown: [17, 17, 40, 40],
        ...(more[index] && { scrollOverVsyncDown: more[index] }),
      },
      load,
      loopMs: [100, 121],
      startLoopMs: [101, 104],
      lost: 0,
      gestures: 4,
      reloaded: false,
    }),
  );
  const kept: StoredCell = {
    ...stored(0, "new reader"),
    runs: [{ measured: "2026-12-31", visits }],
  };
  const version = { model: "iPad", os: "27", webView: "27" };
  const result = { cell: "scroll/text/0", visits };
  return reportOf(
    {
      device: "ipad",
      version,
      base,
      fresh: "new",
      date: "2026-12-31",
      stored: {
        device: "ipad",
        ...version,
        loopMs: 100,
        cells: { [result.cell]: kept },
      },
    },
    [result],
    [judge(result, boundsOf(kept))],
  );
};

it("names a metric that can lose half of its value in a pass with one stored run", () => {
  const report = reportOfPhone([2, 3]);
  expect(report).toContain("scroll/text/0: pass");
  expect(report).toMatch(
    /\*\*Blind in this run:.* scroll down: median frame gap \(fails from 46 ms\)/,
  );
});

it("gives a phone run its verdict at a high load of the Mac and shows that load", () => {
  const report = reportOfPhone([13.8, 12.1]);
  expect(report).toContain("scroll/text/0: pass");
  expect(report).toContain("load of the Mac 12.1-13.8");
});

it("prints the clock at the start of the runs of each visit, and its judgment of heat", () => {
  expect(reportOfPhone([2, 3])).toContain(
    "fixed CPU loop 100-121 ms before and after a visit; at the start of a run base 101-104, new 101-104, new 101-104, base 101-104 ms; heat: none, the slowest is 3 % slower than the fastest, and the limit is 10 % slower.",
  );
});

it("shows the share of frames over one vsync with its noise, and never judges it", () => {
  const report = reportOfPhone(
    [2, 3],
    [
      [10, 10],
      [90, 90],
      [90, 90],
      [12, 12],
    ],
  );
  expect(report).toContain("scroll/text/0: pass");
  expect(report).toMatch(
    /\| scroll down: frames over one vsync \| 11 % \| 90 % \| - \| \d+ % \| +\| not judged, band of this run alone \|/,
  );
  expect(report).not.toMatch(/Blind.*over one vsync/);
});
