import { describe, expect, it } from "vitest";

import {
  footprintOf,
  monitorSampled,
  parseSysmon,
  problemsOf,
} from "./report.ts";

const MiB = 1024 * 1024;
const line = (
  at: number,
  sample: {
    readonly name: string;
    readonly pid: number;
    readonly bytes: number;
  },
) =>
  `${at} ${JSON.stringify({ name: sample.name, pid: sample.pid, physFootprint: sample.bytes, cpuTotalUser: 9_876_543_210 })}`;

const SYSMON = [
  line(100, { name: "com.apple.WebKit.WebContent", pid: 7, bytes: 12 * MiB }),
  line(100, { name: "com.apple.WebKit.WebContent", pid: 9, bytes: 300 * MiB }),
  line(101, { name: "airplayd", pid: 3, bytes: 900 * MiB }),
  "101 not json",
  line(102, { name: "com.apple.WebKit.WebContent", pid: 9, bytes: 410 * MiB }),
  line(105, { name: "com.apple.WebKit.WebContent", pid: 9, bytes: 350 * MiB }),
  line(106, { name: "com.apple.WebKit.WebContent", pid: 7, bytes: 14 * MiB }),
].join("\n");

const MARKS = [
  { phase: "sync:start", at: 99_500 },
  { phase: "sync:end", at: 102_400 },
  { phase: "queries:start", at: 104_000 },
  { phase: "queries:end", at: 105_500 },
  { phase: "update:start", at: 120_000 },
];

describe("the footprint of a phone pass", () => {
  it("keeps the samples of WebContent processes only", () => {
    expect(parseSysmon(SYSMON)).toEqual([
      { at: 100_000, pid: 7, bytes: 12 * MiB },
      { at: 100_000, pid: 9, bytes: 300 * MiB },
      { at: 102_000, pid: 9, bytes: 410 * MiB },
      { at: 105_000, pid: 9, bytes: 350 * MiB },
      { at: 106_000, pid: 7, bytes: 14 * MiB },
    ]);
  });

  it("reads the peak of the WebContent process that started after the launch, for each phase that ended", () => {
    const launched = [
      SYSMON,
      line(103, {
        name: "com.apple.WebKit.WebContent",
        pid: 21,
        bytes: 40 * MiB,
      }),
      line(105, {
        name: "com.apple.WebKit.WebContent",
        pid: 21,
        bytes: 95 * MiB,
      }),
    ].join("\n");
    expect(footprintOf(parseSysmon(launched), MARKS, 103_000)).toEqual({
      pid: 21,
      peakMiB: 95,
      byPhase: { sync: 40, queries: 95, update: null },
    });
  });

  it("reads no footprint when no WebContent process or more than one started after the launch", () => {
    const none = {
      pid: null,
      peakMiB: null,
      byPhase: { sync: null, queries: null, update: null },
    };
    expect(footprintOf(parseSysmon(SYSMON), MARKS, 103_000)).toEqual(none);
    const two = [
      SYSMON,
      line(103, {
        name: "com.apple.WebKit.WebContent",
        pid: 21,
        bytes: 40 * MiB,
      }),
      line(104, {
        name: "com.apple.WebKit.WebContent",
        pid: 22,
        bytes: 60 * MiB,
      }),
    ].join("\n");
    expect(footprintOf(parseSysmon(two), MARKS, 103_000)).toEqual(none);
  });
});

describe("the process monitor of a phone pass", () => {
  it("is sampling once it gave samples of any process in two different seconds", () => {
    expect(monitorSampled(SYSMON)).toBe(true);
    expect(
      monitorSampled(
        [
          line(100, { name: "airplayd", pid: 3, bytes: 900 * MiB }),
          line(101, { name: "SpringBoard", pid: 4, bytes: 80 * MiB }),
        ].join("\n"),
      ),
    ).toBe(true);
  });

  it("is not sampling before its second second, or with lines that hold no sample", () => {
    expect(monitorSampled("")).toBe(false);
    expect(
      monitorSampled(
        [
          line(100, { name: "airplayd", pid: 3, bytes: 900 * MiB }),
          line(100, { name: "SpringBoard", pid: 4, bytes: 80 * MiB }),
          "101 not json",
          "102 {}",
        ].join("\n"),
      ),
    ).toBe(false);
  });
});

describe("the verdict of a phone pass", () => {
  const result = (
    failure: string | null,
    heapPeakMiB: Record<string, number> = { queries: 5.4 },
    summary: {
      update?: number;
      revisedHits?: number | null;
      firstBuildDone?: number | null;
    } = {},
  ) =>
    ({
      summary: {
        failure,
        heapPeakMiB,
        update: 120,
        revisedHits: 50,
        firstBuildDone: 900,
        ...summary,
      },
      answers: [],
    }) as unknown as Parameters<typeof problemsOf>[0];
  const same = {
    queries: 3,
    missing: 0,
    extra: 0,
    empty: false,
    differ: 0,
    examples: [],
  };

  it("fails a pass with no result, a failed phase, or missing, extra or different answers", () => {
    expect(problemsOf(null, null, 8)).toEqual(["the phone returned no result"]);
    expect(
      problemsOf(
        result("index failed"),
        { ...same, missing: 1, extra: 2, differ: 2 },
        8,
      ),
    ).toEqual([
      "the phone answered 2 queries more than were asked",
      "the pass failed on the phone: index failed",
      "1 queries have no answer from the phone",
      "2 queries differ from the Mac",
    ]);
  });

  it("fails a pass whose SQLite heap passed the budget or whose Mac answers are all empty", () => {
    expect(
      problemsOf(
        result(null, { queries: 5.4, update: 8.8 }),
        { ...same, empty: true },
        8,
      ),
    ).toEqual([
      "the Mac found no paper for any query",
      "the SQLite heap peaked at 8.8 MiB, above the budget of 8 MiB",
    ]);
  });

  it("fails a pass whose search after the update finds fewer revised papers than were revised, or whose first build showed no count of items done", () => {
    expect(
      problemsOf(
        result(null, undefined, { revisedHits: 0, firstBuildDone: null }),
        same,
        8,
      ),
    ).toEqual([
      "the search found 0 revised papers after the update of 120 papers, not 50: the search index is stale",
      "the first build of the search index showed no count of items done",
    ]);
    expect(
      problemsOf(
        result(null, undefined, {
          update: 30,
          revisedHits: null,
          firstBuildDone: 0,
        }),
        same,
        8,
      ),
    ).toEqual([
      "the search found null revised papers after the update of 30 papers, not 30: the search index is stale",
      "the first build of the search index showed no count of items done",
    ]);
  });

  it("reads no revised papers when the pass made no update", () => {
    expect(
      problemsOf(
        result(null, undefined, { update: 0, revisedHits: null }),
        same,
        8,
      ),
    ).toEqual([]);
  });

  it("passes a pass whose answers equal the Mac's within the budget", () => {
    expect(problemsOf(result(null), same, 8)).toEqual([]);
  });
});
