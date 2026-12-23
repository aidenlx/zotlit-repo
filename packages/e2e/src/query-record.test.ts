import { describe, expect, it } from "vitest";

import type {
  MeasurementRecord,
  QueryMeasurement,
  TierMeasurement,
  TwoLibraryMeasurement,
} from "./query-record.ts";
import {
  evaluateTier,
  failedEngineChecks,
  formatSummary,
  percentile,
} from "./query-record.ts";

function query(
  overrides: Partial<QueryMeasurement> & Pick<QueryMeasurement, "id">,
): QueryMeasurement {
  return {
    class: "other",
    args: { limit: "100" },
    returnedCount: 100,
    runs: [
      {
        totalMs: 10,
        slices: [4, 8],
        worstSliceReaders: ["scan-page"],
        answerSteps: [1],
      },
    ],
    ...overrides,
  };
}

function twoLibraryPart(
  overrides: Partial<TwoLibraryMeasurement> = {},
): TwoLibraryMeasurement {
  return {
    groupItems: 10_000,
    queries: [],
    cancels: [],
    missedCancels: [],
    complete: true,
    ...overrides,
  };
}

function tier(overrides: Partial<TierMeasurement> = {}): TierMeasurement {
  return {
    items: 10_000,
    queries: [],
    cancels: [],
    missedCancels: [],
    heaps: [],
    twoLibraries: twoLibraryPart(),
    ...overrides,
  };
}

const statuses = (measured: TierMeasurement) =>
  evaluateTier(measured).map(
    ({ kind, subject, status }) => `${kind} ${subject}: ${status}`,
  );

describe("percentile", () => {
  it("gives the nearest-rank value", () => {
    const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(hundred, 99)).toBe(99);
    expect(percentile(hundred, 100)).toBe(100);
    expect(percentile([5, 1, 3], 50)).toBe(3);
  });
});

describe("threshold evaluation", () => {
  it("keeps slice and encoding limits for worker runs, adds UI checks, and fails missing samples", () => {
    const worker = query({
      id: "worker",
      runs: [
        {
          totalMs: 10,
          slices: [80],
          answerSteps: [50],
          worstSliceReaders: [],
          uiGaps: [4, 5],
        },
      ],
    });
    expect(statuses(tier({ queries: [worker] }))).toContain(
      "ui worker: passed",
    );
    expect(statuses(tier({ queries: [worker] }))).toContain(
      "slices worker: failed",
    );
    expect(statuses(tier({ queries: [worker] }))).toContain(
      "answer worker: failed",
    );
    for (const uiGaps of [[40], []]) {
      expect(
        statuses(
          tier({
            queries: [{ ...worker, runs: [{ ...worker.runs[0]!, uiGaps }] }],
          }),
        ),
      ).toContain("ui worker: failed");
    }
  });
  it("judges the median total of the runs against the budget of the class", () => {
    const totals = (...values: number[]) =>
      values.map((totalMs) => ({
        totalMs,
        slices: [1],
        worstSliceReaders: [],
        answerSteps: [1],
      }));
    expect(
      statuses(
        tier({
          queries: [
            query({
              id: "tag",
              class: "selective",
              runs: totals(20, 30, 40, 50, 900),
            }),
            query({
              id: "key",
              class: "selective",
              runs: totals(51, 51, 51, 1, 1),
            }),
            query({ id: "scan", runs: totals(150, 150, 150, 150, 150) }),
          ],
        }),
      ).filter((line) => line.startsWith("total")),
    ).toEqual(["total tag: passed", "total key: failed", "total scan: passed"]);
  });

  it("records a total at 100,000 Items and of limit=all", () => {
    const slow = [
      { totalMs: 9000, slices: [1], worstSliceReaders: [], answerSteps: [1] },
    ];
    expect(
      statuses(
        tier({ items: 100_000, queries: [query({ id: "scan", runs: slow })] }),
      ),
    ).toContain("total scan: recorded");
    expect(
      statuses(
        tier({ queries: [query({ id: "export", class: "all", runs: slow })] }),
      ),
    ).toContain("total export: recorded");
  });

  it("fails the slices of a query on one slice above 32 ms in any run", () => {
    const steady = Array.from({ length: 300 }, () => 8);
    expect(
      statuses(
        tier({
          items: 100_000,
          queries: [
            query({
              id: "export",
              class: "all",
              runs: [
                {
                  totalMs: 1,
                  slices: steady,
                  worstSliceReaders: [],
                  answerSteps: [1],
                },
                {
                  totalMs: 1,
                  slices: [...steady, 32.5],
                  worstSliceReaders: [],
                  answerSteps: [1],
                },
              ],
            }),
          ],
        }),
      ),
    ).toContain("slices export: failed");
  });

  it("fails the slices of a query when the 99th percentile is above 16 ms", () => {
    const slices = [...Array.from({ length: 97 }, () => 8), 20, 20, 20];
    expect(
      statuses(
        tier({
          queries: [
            query({
              id: "scan",
              runs: [
                { totalMs: 1, slices, worstSliceReaders: [], answerSteps: [1] },
              ],
            }),
          ],
        }),
      ),
    ).toContain("slices scan: failed");
  });

  it("passes slices at the limits", () => {
    const slices = [...Array.from({ length: 199 }, () => 16), 32];
    expect(
      statuses(
        tier({
          queries: [
            query({
              id: "scan",
              runs: [
                { totalMs: 1, slices, worstSliceReaders: [], answerSteps: [1] },
              ],
            }),
          ],
        }),
      ),
    ).toContain("slices scan: passed");
  });

  it("holds the steps of the answer to the slice limits", () => {
    const answer = (longest: number) => [
      {
        totalMs: 10,
        slices: [1],
        worstSliceReaders: [],
        answerSteps: [...Array.from({ length: 99 }, () => 8), longest],
      },
    ];
    expect(
      statuses(
        tier({
          queries: [
            query({ id: "short", class: "all", runs: answer(32) }),
            query({ id: "long", class: "all", runs: answer(32.1) }),
          ],
        }),
      ).filter((status) => status.startsWith("answer")),
    ).toEqual(["answer short: passed", "answer long: failed"]);
  });

  it("counts for the scan only the failed engine checks of the queries that read scan pages", () => {
    const run = (slices: number[], answerSteps: number[]) => [
      { totalMs: 10, slices, worstSliceReaders: [], answerSteps },
    ];
    const measured = tier({
      queries: [
        query({ id: "export", class: "all", runs: run([8], [4, 90]) }),
        query({ id: "scan", runs: run([8, 40], [1]) }),
        query({ id: "key", runs: run([8, 40], [1]) }),
      ],
    });

    expect(
      failedEngineChecks(measured, new Set(["export", "scan"])).map(
        ({ kind, subject }) => `${kind} ${subject}`,
      ),
    ).toEqual(["slices scan"]);
  });

  it("judges each cancel against 50 ms from request to settlement", () => {
    expect(
      statuses(
        tier({
          cancels: [
            {
              delivery: "timer",
              query: "export",
              latencyMs: 50,
              worstSliceMs: 9,
            },
            {
              delivery: "cli",
              query: "export",
              latencyMs: 50.1,
              transportMs: 85,
              worstSliceMs: 9,
            },
          ],
        }),
      ),
    ).toEqual(["cancel timer: export: passed", "cancel cli: export: failed"]);
  });

  it("fails a kind of cancel request of which no request reached a running query", () => {
    const measured = tier({
      cancels: [
        { delivery: "timer", query: "export", latencyMs: 9, worstSliceMs: 9 },
      ],
      missedCancels: [
        { delivery: "timer", query: "export at 90%", outcome: "answered" },
        { delivery: "cli", query: "export", outcome: "answered" },
        { delivery: "cli", query: "export", outcome: "failed" },
      ],
    });

    expect(statuses(measured)).toEqual([
      "cancel timer: export: passed",
      "cancel cli: not measured: failed",
    ]);
    expect(
      formatSummary({
        startedAt: "2026-10-05T08:00:00Z",
        environment: [],
        notes: [],
        rawPath: "raw.json",
        tiers: [measured],
      }),
    ).toContain("**Result: FAILED.** 1 of 2 thresholds failed.");
  });
});

describe("queries over two Libraries", () => {
  const run = (totalMs: number, slices: number[]) => [
    { totalMs, slices, worstSliceReaders: [], answerSteps: [1] },
  ];

  it("holds them to the slice limits and records their totals", () => {
    const measured = tier({
      twoLibraries: twoLibraryPart({
        queries: [
          query({ id: "two-scan", runs: run(9000, [8, 16]) }),
          query({ id: "two-all", class: "all", runs: run(9000, [8, 32.5]) }),
        ],
        cancels: [],
        missedCancels: [],
      }),
    });

    expect(statuses(measured)).toEqual([
      "slices two-scan: passed",
      "answer two-scan: passed",
      "total two-scan: recorded",
      "slices two-all: failed",
      "answer two-all: passed",
      "total two-all: recorded",
    ]);
  });

  it("fails when no cancel request reached a running query of two Libraries, whatever the cancels of one Library measured", () => {
    expect(
      statuses(
        tier({
          cancels: [
            { delivery: "timer", query: "all", latencyMs: 9, worstSliceMs: 9 },
          ],
          twoLibraries: twoLibraryPart({
            queries: [],
            cancels: [],
            missedCancels: [
              { delivery: "timer", query: "two-all", outcome: "answered" },
            ],
          }),
        }),
      ),
    ).toEqual([
      "cancel timer: all: passed",
      "cancel timer: not measured, two Libraries: failed",
    ]);
  });

  it("fails a tier that has no part over two Libraries, or a part that the run did not end", () => {
    const incomplete = ["complete two Libraries: failed"];
    expect(statuses(tier({ twoLibraries: undefined }))).toEqual(incomplete);
    expect(
      statuses(tier({ twoLibraries: twoLibraryPart({ complete: false }) })),
    ).toEqual(incomplete);
    expect(
      formatSummary({
        startedAt: "2026-10-05T08:00:00Z",
        environment: [],
        notes: [],
        rawPath: "raw.json",
        tiers: [tier({ twoLibraries: undefined })],
      }),
    ).toContain("**Result: FAILED.** 1 of 1 thresholds failed.");
  });
});

describe("summary", () => {
  const record: MeasurementRecord = {
    startedAt: "2026-10-05T08:00:00Z",
    environment: ["Machine: macOS arm64."],
    notes: ["Keyset paging meets the budgets."],
    rawPath: ".scratch/query-measure/raw.json",
    tiers: [
      tier({
        queries: [
          query({
            id: "tag-rare",
            class: "selective",
            returnedCount: 10,
            runs: [
              {
                totalMs: 12,
                slices: [3, 9.25],
                worstSliceReaders: [],
                answerSteps: [1],
              },
              {
                totalMs: 60,
                slices: [2, 40],
                worstSliceReaders: [],
                answerSteps: [1],
              },
              {
                totalMs: 14,
                slices: [5],
                worstSliceReaders: [],
                answerSteps: [1],
              },
            ],
          }),
        ],
        cancels: [
          {
            delivery: "cli",
            query: "export",
            latencyMs: 12.34,
            transportMs: 85,
            worstSliceMs: 9,
          },
        ],
        heaps: [
          {
            query: "export",
            class: "all",
            returnedCount: 20_000,
            beforeBytes: 12 * 1024 * 1024,
            peakBytes: 40 * 1024 * 1024,
            afterAnswerBytes: 64 * 1024 * 1024,
          },
        ],
      }),
    ],
  };
  const summary = formatSummary(record);

  it("leads with the verdict and lists each failed threshold", () => {
    expect(summary).toContain("**Result: FAILED.** 1 of 4 thresholds failed.");
    expect(summary).toContain(
      "- 10,000 Items, slices, `tag-rare`: p99 40.0 ms (limit 16), max 40.0 ms (limit 32)",
    );
  });
});
