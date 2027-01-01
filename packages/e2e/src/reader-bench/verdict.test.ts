import { describe, expect, it } from "vitest";

import type { Bounds } from "./noise.ts";
import type { CellResult, Visit } from "./verdict.ts";
import { judge, onBusyMac } from "./verdict.ts";

import {
  scrollsVoidedByHeat,
  iphoneScrollTextBounds,
} from "#reader-bench/__fixtures__/heat-voided.ts";

const visit = (
  side: Visit["side"],
  drawnOut: number,
  more: Partial<Visit> = {},
): Visit => ({
  side,
  samples: { drawnOut: [drawnOut - 5, drawnOut, drawnOut + 5] },
  load: [2, 3],
  loopMs: [100, 101],
  startLoopMs: [],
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
const bounds = (more: Partial<Bounds> = {}): Bounds => ({
  runs: 3,
  samples: [],
  value: 600,
  band: 40,
  budget: { value: 600, band: 40 },
  ...more,
});
const stored = { drawnOut: bounds() };

describe("judge", () => {
  it.each([
    ["passes a new build inside the band", run(600, 630, 610), "pass"],
    ["fails a value over the budget", run(630, 645, 630), "fail"],
    ["gives no verdict on a bad control", run(600, 700, 660), "not usable"],
    ["gives a control of single visits more room", run(600, 630, 650), "pass"],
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

  it("fails a new build that is worse than trunk and inside its budget", () => {
    expect(
      judge(run(600, 660, 600), {
        drawnOut: bounds({ budget: { value: 700, band: 40 } }),
      }),
    ).toMatchObject({ verdict: "fail" });
  });

  it("gives a budget of another day the wider band", () => {
    expect(
      judge(run(640, 645, 640), {
        drawnOut: bounds({ budget: { value: 600, band: 60 } }),
      }),
    ).toMatchObject({ verdict: "pass" });
  });

  const heated = (name: string, clocks: Partial<Visit>) => {
    const cool = name.startsWith("pinch") ? [] : [100, 101, 103, 100];
    return judge(
      {
        cell: name,
        visits: [
          visit("base", 600, { startLoopMs: cool }),
          visit("new", 600, { startLoopMs: cool, ...clocks }),
          visit("base", 600, { startLoopMs: cool }),
        ],
      },
      stored,
    );
  };

  it.each([
    ["scroll/text/0", { startLoopMs: [120, 120, 120, 120] }],
    ["open/text/0", { startLoopMs: [120] }],
    ["scroll/text/0", { startLoopMs: [100, 101, 120, 120] }],
  ])(
    "gives no verdict when a run of %s starts on a slower device: %o",
    (name, clocks) => {
      expect(heated(name, clocks)).toMatchObject({
        verdict: "not usable",
        reasons: [
          "the fixed CPU loop at the start of a run was 20 % slower: heat",
        ],
      });
    },
  );

  it("gives no verdict when each run starts slower than the device before the visits", () => {
    const visits = (["base", "new", "base"] as const).map((side) =>
      visit(side, 600, { startLoopMs: [120, 120] }),
    );
    expect(judge({ cell: "scroll/text/0", visits }, stored).verdict).toBe(
      "not usable",
    );
  });

  it("judges heat by the clock around a visit only where no run starts cool", () => {
    const around = (name: string, loop: number) =>
      heated(name, { loopMs: [loop, loop + 1] }).verdict;
    expect([
      around("pinch/text/0", 115),
      around("pinch/text/0", 130),
      around("scroll/text/0", 130),
    ]).toEqual(["pass", "not usable", "pass"]);
  });

  it("gives five recorded iPhone scrolls that the clock around the visits voided their verdict", () => {
    expect(
      scrollsVoidedByHeat.map(({ startedUtc, result }) => {
        const bounds =
          result.cell === "scroll/text/0" ? iphoneScrollTextBounds : undefined;
        return [startedUtc, result.cell, judge(result, bounds).verdict];
      }),
    ).toEqual([
      ["07-14-57", "scroll/text/0", "pass"],
      ["07-14-57", "scroll/long/0", "pass"],
      ["07-17-34", "scroll/text/0", "pass"],
      ["07-18-43", "scroll/text/0", "pass"],
      ["10-54-04", "scroll/text/0", "fail"],
    ]);
  });

  const drawing = (
    trunk: readonly [first: number[], last: number[]],
    fresh: number[],
    never: boolean,
  ) => {
    const pinches = (side: Visit["side"], drawPinchesOut: number[]) =>
      visit(side, 600, { samples: { drawPinchesOut } });
    return judge(
      cell(
        pinches("base", trunk[0]),
        pinches("new", fresh),
        pinches("base", trunk[1]),
      ),
      {
        drawPinchesOut: bounds({
          value: 0,
          band: 0.2,
          budget: undefined,
          never,
        }),
      },
    ).verdict;
  };
  const none = [0, 0, 0, 0, 0, 0, 0];
  const one = [0, 0, 0, 1, 0, 0, 0];

  it("fails a build that draws in fewer than half of its pinches", () => {
    expect(drawing([none, none], [1, 0, 0, 1, 0, 1, 0], false)).toBe("fail");
  });

  it("fails one page draw only where trunk never has one", () => {
    expect([
      drawing([none, none], one, true),
      drawing([none, none], one, false),
      drawing([one, none], one, true),
    ]).toEqual(["fail", "pass", "pass"]);
  });

  it("judges a run without stored runs by the noise of its own trunk visits", () => {
    expect([
      judge(run(600, 610, 600), undefined).verdict,
      judge(run(600, 900, 600), undefined).verdict,
    ]).toEqual(["pass", "fail"]);
  });

  it("takes a wider band while few runs are stored", () => {
    const few = (runs: number) =>
      judge(run(600, 620, 600), {
        drawnOut: bounds({ runs, samples: [595, 600, 605], budget: undefined }),
      }).rows[0]!.bounds!.band;
    expect(few(1)).toBeGreaterThan(few(2));
  });

  it("gives no verdict to a desktop run with a raised load limit", () => {
    expect(onBusyMac(judge(run(600, 600, 600), stored))).toMatchObject({
      verdict: "not usable",
    });
  });

  it("has no verdict without stored runs when a visit has one value", () => {
    const memory = (side: Visit["side"], value: number) =>
      visit(side, 600, { samples: { pageOpen: [value] } });
    expect(
      judge(
        cell(memory("base", 300), memory("new", 900), memory("base", 300)),
        undefined,
      ),
    ).toMatchObject({ verdict: "no baseline" });
  });

  it("fails a lower value of a metric where more is better", () => {
    const frames = (side: Visit["side"], value: number) =>
      visit(side, 600, { samples: { framesOut: [value] } });
    expect(
      judge(cell(frames("base", 37), frames("new", 10), frames("base", 37)), {
        framesOut: bounds({ value: 37, band: 2, budget: undefined }),
      }),
    ).toMatchObject({ verdict: "fail" });
  });
});
