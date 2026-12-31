import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  busyReason,
  pluginStartupMs,
  startupCheck,
  startupVerdict,
} from "./startup-record.ts";

const capture = await readFile(
  join(import.meta.dirname, "__fixtures__", "dev-startup.json"),
  "utf8",
);

const FIXTURE_MS = { "zotlit-reader": 13, zotlit: 58.7 };

describe("pluginStartupMs", () => {
  it("reads each plugin's communityPlugins duration from a dev:startup capture", () => {
    expect(pluginStartupMs(capture, ["zotlit-reader", "zotlit"])).toEqual(
      FIXTURE_MS,
    );
  });
});

const startup = (median: number) => ({
  median,
  min: median,
  max: median,
  runs: [median],
});

const summary = {
  zotlit: {
    daily: {
      plugin: startup(70),
      onloadToUsable: startup(125),
      snapshotCapped: 0,
    },
  },
};

describe("startupCheck", () => {
  it("fails a daily start whose onload to usable median is above onloadToUsableDailyMs", () => {
    expect(
      startupCheck(summary, { zotlit: { onloadToUsableDailyMs: 120 } })
        .failures,
    ).toEqual([
      "zotlit daily onload to usable: median 125 ms is above its budget of 120 ms by 5 ms",
    ]);
  });

  it("passes it within the budget, and fails a budget that has no measurement", () => {
    expect(
      startupCheck(summary, {
        zotlit: {
          onloadToUsableDailyMs: 130,
          startupDailyMs: 100,
          startupUpdateMs: 100,
        },
      }).failures,
    ).toEqual([
      "zotlit update communityPlugins: no measurement to compare with 100 ms",
    ]);
  });
});

describe("busyReason", () => {
  it("starts a measurement below a load of 6 and refuses it from 6", () => {
    expect(busyReason(5.9)).toBeUndefined();
    expect(busyReason(6)).toContain("load average is 6.0, at or above 6");
  });
});

describe("startupVerdict", () => {
  const budgets = { zotlit: { startupDailyMs: 60 } };

  it("calls a measurement not usable from a load of 6 at the end, also above its budget", () => {
    expect(
      startupVerdict(summary, { budgets, check: true, endLoad: 6 }),
    ).toMatchObject({
      usable: false,
    });
  });

  it("compares a measurement with its budget when the load stays below the limit", () => {
    expect(
      startupVerdict(summary, { budgets, check: true, endLoad: 5.9 }),
    ).toMatchObject({
      usable: true,
      failures: [
        "zotlit daily communityPlugins: median 70 ms is above its budget of 60 ms by 10 ms",
      ],
    });
  });

  it("gives no pass or fail under a raised limit, and still gives the times without a check", () => {
    const raised = { budgets, endLoad: 5.9, maxLoad: 10 };
    expect(
      [true, false].map(
        (check) => startupVerdict(summary, { ...raised, check }).usable,
      ),
    ).toEqual([false, true]);
  });
});
