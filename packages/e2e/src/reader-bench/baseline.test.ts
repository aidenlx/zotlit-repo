import { describe, expect, it } from "vitest";

import type { StoredCell, StoredRun } from "./baseline.ts";
import { addRun, boundsOf, floorsOf } from "./baseline.ts";
import { noiseBand } from "./noise.ts";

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
  digest: "old reader",
  budgets: {},
  runs,
});
const drawnOf = (cell: StoredCell) => boundsOf(cell).drawnOut!;
const next = { commit: "new", digest: "new reader" };
const quiet = run(600, 600);
const pinches = (...drawPinchesOut: number[]): StoredRun => ({
  measured: "2026-12-31",
  visits: (["base", "new", "new", "base"] as const).map((side) => ({
    side,
    samples: { drawPinchesOut },
  })),
});

describe("boundsOf", () => {
  it("keeps the distance between runs out of the band and in the one of the budget", () => {
    const { band, budget } = drawnOf(stored(quiet, quiet, run(680, 680)));
    expect(budget!.band - band).toBe(80);
    expect(band).toBeLessThanOrEqual(90);
  });

  it("takes the noise from the visits of all runs", () => {
    expect(drawnOf(stored(quiet, run(600, 600, 50))).band).toBeGreaterThan(
      drawnOf(stored(quiet)).band,
    );
  });

  it("has a budget from three stored runs of the present reader", () => {
    const three = stored(quiet, quiet, quiet);
    expect([
      drawnOf(stored(quiet, quiet)).budget,
      drawnOf(three).budget?.value,
      boundsOf(three, next).drawnOut!.budget,
    ]).toEqual([undefined, 600, undefined]);
  });

  it("knows from seven runs that an event never happens in trunk", () => {
    const never = (...runs: StoredRun[]) =>
      boundsOf(stored(...runs)).drawPinchesOut!.never;
    const none = Array.from({ length: 6 }, () => pinches(0, 0, 0));
    expect([
      never(...none),
      never(...none, pinches(0, 0, 0)),
      never(...none, pinches(0, 1, 0)),
    ]).toEqual([false, true, false]);
  });
});

describe("addRun", () => {
  it("starts separate samples and budgets when the stroke travel changes", () => {
    const before = { ...stored(quiet, quiet, quiet), travelPx: 360 };
    expect(
      boundsOf(before, { ...before, travelPx: 540 }).drawnOut!.budget,
    ).toBeUndefined();
    expect(drawnOf(before).budget?.value).toBe(600);
    const after = addRun(before, before, { ...quiet, travelPx: 540 });
    expect(after.travelPx).toBe(540);
    expect(after.runs).toHaveLength(1);
    expect(after.budgets).toEqual({});
    expect(
      addRun(after, before, { ...quiet, travelPx: 540 }).runs,
    ).toHaveLength(2);
  });

  it("replaces the runs of another reader, and never makes its budget looser", () => {
    const budget = (value: number) =>
      [1, 2, 3].reduce<StoredCell>(
        (cell) => addRun(cell, next, run(value, value)),
        stored(quiet, quiet, quiet),
      );
    expect(
      [500, 700].map((value) => drawnOf(budget(value)).budget!.value),
    ).toEqual([500, 600]);
  });

  it("adds a run of the same reader", () => {
    const before = stored(quiet);
    expect(addRun(before, before, run(610, 610)).runs).toHaveLength(2);
  });

  it("takes no budget from a reader with too few runs", () => {
    expect(addRun(stored(quiet, quiet), next, quiet).budgets).toEqual({});
  });
});

describe("floorsOf", () => {
  it("takes the noise that a stored run already lost from the band", () => {
    const cell = stored(run(600, 605), run(600, 605), run(600, 605));
    expect(floorsOf(cell)[0]!.loss).toBe(drawnOf(cell).band - 5);
  });

  it("names a metric blind when half of its value can get lost", () => {
    const blind = (spread: number) =>
      floorsOf(
        stored(
          run(600, 600, spread),
          run(600, 600, spread),
          run(600, 600, spread),
        ),
      )[0]!.blind;
    expect([blind(50), blind(400)]).toEqual([false, true]);
  });
});

describe("floorsOf an event", () => {
  it("counts the events that fail, and is blind for one when trunk has them", () => {
    const floor = (some: number) => {
      const { blind, events } = floorsOf(
        stored(
          pinches(0, 0, 0, 0, some, 0, 0),
          ...Array.from({ length: 6 }, () => pinches(0, 0, 0, 0, 0, 0, 0)),
        ),
      )[0]!;
      return { blind, events };
    };
    expect(floor(0)).toEqual({ blind: false, events: { fail: 1, of: 14 } });
    expect(floor(1)).toEqual({ blind: true, events: { fail: 4, of: 14 } });
  });
});

describe("noiseBand", () => {
  it("is the difference that two visits of one build stay under", () => {
    expect(noiseBand("gapP95Out", [10, 10, 10, 10], { size: 4 })).toBe(2);
    const wide = noiseBand("gapP95Out", [10, 20, 30, 40, 50], { size: 5 });
    expect(wide).toBeGreaterThan(20);
    expect(wide).toBeLessThanOrEqual(40);
  });
});
