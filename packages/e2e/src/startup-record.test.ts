import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { pluginStartupMs, startupCheck } from "./startup-record.ts";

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

describe("startupCheck", () => {
  const summary = {
    zotlit: {
      daily: {
        plugin: startup(70),
        onloadToUsable: startup(125),
        snapshotCapped: 0,
      },
    },
  };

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
