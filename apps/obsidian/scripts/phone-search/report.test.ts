import { describe, expect, it } from "vitest";

import type { PassResult } from "../__fixtures__/search-pass/pass.ts";
import {
  footprintOf,
  monitorSampled,
  parseSysmon,
  problemsOf,
  progressProblems,
  recordProblems,
  restartProblems,
} from "./report.ts";

const MiB = 1024 * 1024;
const passSummary: PassResult["summary"] = {
  storage: "memory",
  sqlite: "",
  queries: 0,
  update: 0,
  ms: {},
  heapPeakMiB: {},
  wasmMiB: {},
  revisedHits: null,
  firstBuildDone: null,
  firstBuildTotal: null,
  syncBuildDone: null,
  syncBuildTotal: null,
  p50: 0,
  p95: 0,
  max: 0,
  p95ByClass: {},
  failure: null,
  userAgent: "",
  searchBudgetMiB: 0,
};
const passResult = (summary: Partial<PassResult["summary"]>): PassResult => ({
  summary: { ...passSummary, ...summary },
  answers: [],
  finalAnswers: [],
  records: [],
});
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
    passResult({
      failure,
      heapPeakMiB,
      update: 120,
      revisedHits: 50,
      firstBuildDone: 900,
      ...summary,
    });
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

describe("the stored search records of a phone pass", () => {
  const yearOf = (date: string) => (date.startsWith("0987") ? "987" : "");
  const mac = [
    ["NAME0001", "Li Wei", "2020", "2020-00-00 2020"],
    ["LONG0001", "Ada One; Bo Two; Cy Three", "2021", "2021-00-00 2021"],
    ["DATE0001", "Ola Datewright", "987", "0987-00-00 987"],
  ] as const;
  const rules = [
    { key: "NAME0001", rule: "name-order", creators: "Li Wei" },
    { key: "LONG0001", rule: "long-authors", holds: ["Ada One", "Cy Three"] },
    { key: "DATE0001", rule: "odd-date", datedYear: true },
  ];

  it("passes records that equal the Mac's and keep each rule", () => {
    expect(recordProblems({ device: mac, mac }, rules, yearOf)).toEqual([]);
  });

  it("fails a missing record, a record that differs from the Mac, a wrong name order, a lost creator or a year that the date does not give", () => {
    expect(
      recordProblems(
        {
          device: [
            ["NAME0001", "Wei Li", "2020", "2020-00-00 2020"],
            ["LONG0001", "Ada One; Bo Two", "2021", "2021-00-00 2021"],
          ],
          mac,
        },
        rules,
        yearOf,
      ),
    ).toEqual([
      "the name-order record of NAME0001 differs from the Mac",
      'the name-order record of NAME0001 stores the creators "Wei Li", not "Li Wei"',
      "the long-authors record of LONG0001 differs from the Mac",
      'the long-authors record of LONG0001 lost the creator "Cy Three"',
      "the phone stored no search record for the odd-date item DATE0001",
    ]);
    expect(
      recordProblems(
        {
          device: [["DATE0001", "Ola Datewright", "", "0987-00-00 987"]],
          mac: [["DATE0001", "Ola Datewright", "", "0987-00-00 987"]],
        },
        [rules[2]!],
        yearOf,
      ),
    ).toEqual([
      'the odd-date record of DATE0001 stores the year "" for the date "0987-00-00 987", not "987"',
    ]);
  });
});

describe("the progress line of a phone pass", () => {
  const summary = (
    done: number | null,
    total: number | null,
    sync: readonly [number | null, number | null] = [900, 900],
  ): PassResult["summary"] => ({
    ...passSummary,
    firstBuildDone: done,
    firstBuildTotal: total,
    syncBuildDone: sync[0],
    syncBuildTotal: sync[1],
  });

  it("passes a count of done items of the total that the Mac showed", () => {
    expect(progressProblems(summary(900, 900), summary(900, 900))).toEqual([]);
  });

  it("fails no total, more done than the total, or a total other than the Mac's", () => {
    expect(progressProblems(summary(10, null), summary(900, 900))).toEqual([
      "the first build of the search index showed no total of items",
      "the first build showed a total of null items, the Mac 900",
    ]);
    expect(progressProblems(summary(950, 920), summary(900, 900))).toEqual([
      "the first build showed 950 done of 920",
      "the first build showed a total of 920 items, the Mac 900",
    ]);
  });

  it("fails a first sync that showed no total, more done than the total, or a total other than the Mac's", () => {
    expect(
      progressProblems(summary(900, 900, [null, null]), summary(900, 900)),
    ).toEqual([
      "the first sync with the search index showed no total of items",
      "the first sync showed a total of null items, the Mac 900",
    ]);
    expect(
      progressProblems(summary(900, 900, [960, 930]), summary(900, 900)),
    ).toEqual([
      "the first sync showed 960 done of 930",
      "the first sync showed a total of 930 items, the Mac 900",
    ]);
  });
});

describe("the search after a restart in a phone pass", () => {
  const restart = (
    summary: {
      failure?: string | null;
      firstBuildDone?: number | null;
      heap?: number;
    } = {},
  ) =>
    passResult({
      failure: summary.failure ?? null,
      firstBuildDone: summary.firstBuildDone ?? null,
      heapPeakMiB: { restartAnswer: summary.heap ?? 4.2 },
    });
  const same = {
    queries: 3,
    missing: 0,
    extra: 0,
    empty: false,
    differ: 0,
    examples: [],
  };

  it("passes a search on the stored index with the Mac's answers", () => {
    expect(restartProblems(restart(), same, 8)).toEqual([]);
  });

  it("fails no result, a failure, a new build, a heap above the budget or answers that differ", () => {
    expect(restartProblems(null, null, 8)).toEqual([
      "the phone returned no result after the restart",
    ]);
    expect(
      restartProblems(
        restart({ failure: "closed", firstBuildDone: 40, heap: 9.5 }),
        { ...same, differ: 2, missing: 1 },
        8,
      ),
    ).toEqual([
      "the search after the restart failed: closed",
      "the restart built the search index again instead of using the stored index",
      "the SQLite heap after the restart peaked at 9.5 MiB, above the budget of 8 MiB",
      "after the restart 2 queries differ from the Mac, 1 have no answer and 0 are extra",
    ]);
  });
});
