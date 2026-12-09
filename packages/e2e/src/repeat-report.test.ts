import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  formatRepeatReport,
  summarizeRepeat,
  writeRepeatReport,
} from "./repeat-report.ts";

const vitestJson = (cases: Record<string, "passed" | "failed">) =>
  JSON.stringify({
    success: Object.values(cases).every((status) => status === "passed"),
    testResults: [
      {
        assertionResults: Object.entries(cases).map(([fullName, status]) => ({
          fullName,
          status,
        })),
      },
    ],
  });

describe("summarizeRepeat", () => {
  it("counts the passed runs and lists each failing case with the runs it failed in", () => {
    const report = summarizeRepeat([
      { run: 1, passed: true, failedCases: [] },
      { run: 2, passed: false, failedCases: ["banner folds"] },
      { run: 3, passed: true, failedCases: [] },
      { run: 4, passed: false, failedCases: ["banner folds"] },
    ]);
    expect(report).toMatchObject({
      runs: 4,
      passed: 2,
      passRate: 0.5,
      failingCases: [{ name: "banner folds", failedRuns: [2, 4] }],
    });
    expect(formatRepeatReport(report)).toBe(
      [
        "Pass rate: 2 of 4 runs (50%).",
        "  failed in 2 of 4 (run 2, 4): banner folds",
      ].join("\n"),
    );
  });
});

describe("writeRepeatReport", () => {
  it("reads results.json of each run folder, counts a run without one as failed, and writes repeat.json", async () => {
    const results = await mkdtemp(join(tmpdir(), "zotlit-repeat-"));
    try {
      await mkdir(join(results, "run-1"));
      await writeFile(
        join(results, "run-1", "results.json"),
        vitestJson({ "banner folds": "passed" }),
      );
      await mkdir(join(results, "run-2"));
      await writeFile(
        join(results, "run-2", "results.json"),
        vitestJson({ "banner folds": "failed" }),
      );
      await mkdir(join(results, "run-3"));
      const report = writeRepeatReport(results, 3);
      expect(report.passed).toBe(1);
      expect(report.failingCases.map(({ name }) => name)).toEqual([
        "banner folds",
        "(the run wrote no results.json)",
      ]);
      expect(
        JSON.parse(await readFile(join(results, "repeat.json"), "utf8")),
      ).toEqual(report);
    } finally {
      await rm(results, { recursive: true, force: true });
    }
  });

  it("reads the results.json of the evidence folder for a single run", async () => {
    const results = await mkdtemp(join(tmpdir(), "zotlit-repeat-"));
    try {
      await writeFile(
        join(results, "results.json"),
        vitestJson({ "banner folds": "passed" }),
      );
      expect(formatRepeatReport(writeRepeatReport(results, 1))).toBe(
        "Pass rate: 1 of 1 runs (100%).",
      );
    } finally {
      await rm(results, { recursive: true, force: true });
    }
  });
});
