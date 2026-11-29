import { describe, expect, it } from "vitest";

import { footprintOf, parseSysmon, problemsOf } from "./report.ts";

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

  it("reads the peak of the busiest WebContent process for each phase that ended", () => {
    expect(footprintOf(parseSysmon(SYSMON), MARKS)).toEqual({
      pid: 9,
      peakMiB: 410,
      byPhase: { sync: 410, queries: 350, update: null },
    });
  });
});

describe("the verdict of a phone pass", () => {
  const result = (
    failure: string | null,
    heapPeakMiB: Record<string, number> = { queries: 5.4 },
  ) =>
    ({
      summary: { failure, heapPeakMiB },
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

  it("passes a pass whose answers equal the Mac's within the budget", () => {
    expect(problemsOf(result(null), same, 8)).toEqual([]);
  });
});
