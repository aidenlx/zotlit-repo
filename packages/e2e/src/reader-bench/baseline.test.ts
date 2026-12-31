import { describe, expect, it } from "vitest";

import type { StoredCell, StoredRun } from "./baseline.ts";
import { addRun, boundsOf, floorsOf, noiseBand } from "./baseline.ts";

const run = (base: number, fresh: number, spread = 5): StoredRun => ({
  measured: "2026-12-31",
  visits: (
    [
      ["base", base],
      ["new", fresh],
      ["new", fresh],
      ["base", base],
    ] as const
  ).map(([side, value]) => ({
    side,
    samples: { drawnOut: [value - spread, value, value + spread] },
  })),
});
const stored = (...runs: StoredRun[]): StoredCell => ({
  commit: "old",
  budgets: {},
  runs,
});
const drawnOf = (cell: StoredCell) => boundsOf(cell).drawnOut!;

describe("boundsOf", () => {
  it("keeps the distance between runs out of the band and in the one of the budget", () => {
    const { band, budgetBand } = drawnOf(stored(run(600, 600), run(680, 680)));
    expect(budgetBand - band).toBe(80);
    expect(band).toBeLessThanOrEqual(90);
  });

  it("takes the noise from the visits of all runs", () => {
    const quiet = run(600, 600);
    expect(drawnOf(stored(quiet, run(600, 600, 50))).band).toBeGreaterThan(
      drawnOf(stored(quiet)).band,
    );
  });
});

describe("addRun", () => {
  it("replaces the runs of another commit, and never makes its budget looser", () => {
    const budget = (value: number) =>
      drawnOf(addRun(stored(run(600, 600)), "new", run(value, value))).budget;
    expect([budget(500), budget(700)]).toEqual([500, 600]);
  });

  it("adds a run of the same commit", () => {
    expect(
      addRun(stored(run(600, 600)), "old", run(610, 610)).runs,
    ).toHaveLength(2);
  });
});

describe("floorsOf", () => {
  it("takes the noise that a stored run already lost from the band", () => {
    const cell = stored(run(600, 605));
    expect(floorsOf(cell)[0]!.loss).toBe(drawnOf(cell).band - 5);
  });

  it("names a metric blind when half of its value can get lost", () => {
    const blind = (spread: number) =>
      floorsOf(stored(run(600, 600, spread)))[0]!.blind;
    expect([blind(50), blind(400)]).toEqual([false, true]);
  });
});

describe("noiseBand", () => {
  it("is the difference that two visits of one build stay under", () => {
    expect(noiseBand("gapP95Out", [10, 10, 10, 10], 4)).toBe(2);
    const wide = noiseBand("gapP95Out", [10, 20, 30, 40, 50], 5);
    expect(wide).toBeGreaterThan(20);
    expect(wide).toBeLessThanOrEqual(40);
  });
});
