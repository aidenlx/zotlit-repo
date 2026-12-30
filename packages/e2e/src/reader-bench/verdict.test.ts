import { describe, expect, it } from "vitest";

import type { CellResult, StoredCell, Visit } from "./verdict.ts";
import { judge, noiseBand, onBusyMac, storeCell } from "./verdict.ts";

const visit = (
  side: Visit["side"],
  drawnOut: number,
  more: Partial<Visit> = {},
): Visit => ({
  side,
  samples: { drawnOut: [drawnOut - 5, drawnOut, drawnOut + 5] },
  load: [2, 3],
  loopMs: [100, 101],
  lost: 0,
  gestures: 3,
  reloaded: false,
  ...more,
});
const cell = (...visits: Visit[]): CellResult => ({
  cell: "pinch/text/0",
  visits,
});
const run = (first: number, fresh: number, last: number) =>
  cell(visit("base", first), visit("new", fresh), visit("base", last));
const stored: StoredCell = { drawnOut: { value: 600, band: 40, budget: 600 } };

describe("judge", () => {
  it.each([
    ["passes a new build inside the band", run(600, 630, 610), "pass"],
    ["fails a new build that is worse than trunk", run(600, 660, 600), "fail"],
    ["fails a value over the budget", run(630, 645, 630), "fail"],
    ["gives no verdict on a bad control", run(600, 700, 650), "not usable"],
    [
      "gives no verdict when the device got slower",
      cell(
        visit("base", 600),
        visit("new", 700, { loopMs: [130, 131] }),
        visit("base", 600),
      ),
      "not usable",
    ],
    [
      "accepts a loop that is slow at one end of a visit",
      cell(
        visit("base", 600),
        visit("new", 600, { loopMs: [100, 130] }),
        visit("base", 600),
      ),
      "pass",
    ],
    [
      "gives no verdict when the touches did not reach the page",
      cell(
        visit("base", 600),
        visit("new", 600, { lost: 2 }),
        visit("base", 600),
      ),
      "not usable",
    ],
    [
      "gives no verdict without the second visit of trunk",
      cell(visit("base", 600), visit("new", 700)),
      "not usable",
    ],
    [
      "fails a new build that made the page reload",
      cell(
        visit("base", 600),
        visit("new", 600, { reloaded: true }),
        visit("base", 600),
      ),
      "fail",
    ],
  ])("%s", (_, result, verdict) => {
    expect(judge(result, stored)).toMatchObject({ verdict });
  });

  it("gives no verdict to a run that started on a busy Mac", () => {
    expect(onBusyMac(judge(run(600, 600, 600), stored))).toMatchObject({
      verdict: "not usable",
    });
  });

  it("has no verdict for a device without a baseline", () => {
    expect(judge(run(600, 900, 600), undefined)).toMatchObject({
      verdict: "no baseline",
    });
  });

  it("fails a lower value of a metric where more is better", () => {
    const frames = (side: Visit["side"], value: number) =>
      visit(side, 600, { samples: { framesOut: [value] } });
    expect(
      judge(cell(frames("base", 37), frames("new", 10), frames("base", 37)), {
        framesOut: { value: 37, band: 2, budget: 37 },
      }),
    ).toMatchObject({ verdict: "fail" });
  });
});

describe("storeCell", () => {
  const before = { measured: "2026-12-31", commit: "old", metrics: stored };

  it("widens the band to the difference between two runs of one build", () => {
    const band = (commit: string) =>
      storeCell(run(700, 700, 700), commit, before).drawnOut!.band;
    expect([band("old"), band("new")]).toEqual([100, 15]);
  });

  it("holds the run that it comes from", () => {
    const one = (side: Visit["side"], drawnOut: number) =>
      visit(side, drawnOut, { samples: { drawnOut: [drawnOut] } });
    const result = cell(
      one("base", 598.2344),
      one("new", 535.6797),
      one("base", 420.6641),
    );
    expect(judge(result, storeCell(result, "new")).verdict).toBe("pass");
  });

  it("makes a budget stricter and never looser", () => {
    const at = (budget: number) =>
      storeCell(run(600, 600, 600), "new", {
        ...before,
        metrics: { drawnOut: { value: budget, band: 40, budget } },
      }).drawnOut!.budget;
    expect([at(500), at(700)]).toEqual([500, 600]);
  });
});

describe("noiseBand", () => {
  it("is the difference that two visits of one build stay under", () => {
    expect(noiseBand([10, 10, 10, 10], 4, 2)).toBe(2);
    const wide = noiseBand([10, 20, 30, 40, 50], 5, 2);
    expect(wide).toBeGreaterThan(20);
    expect(wide).toBeLessThanOrEqual(40);
    expect(noiseBand([10, 20, 30, 40, 50], 5, 2)).toBe(wide);
  });
});
