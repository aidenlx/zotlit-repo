import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface RunOutcome {
  run: number;
  passed: boolean;
  failedCases: string[];
}

export interface RepeatReport {
  runs: number;
  passed: number;
  passRate: number;
  outcomes: RunOutcome[];
  failingCases: { name: string; failedRuns: number[] }[];
}

interface VitestJson {
  success: boolean;
  testResults: {
    assertionResults: { fullName: string; status: string }[];
  }[];
}

export function readRunOutcome(results: string, run: number): RunOutcome {
  return readOutcome(join(results, `run-${run}`, "results.json"), run);
}

function readOutcome(file: string, run: number): RunOutcome {
  if (!existsSync(file))
    return {
      run,
      passed: false,
      failedCases: ["(the run wrote no results.json)"],
    };
  const json = JSON.parse(readFileSync(file, "utf8")) as VitestJson;
  const failedCases = json.testResults.flatMap(({ assertionResults }) =>
    assertionResults
      .filter(({ status }) => status === "failed")
      .map(({ fullName }) => fullName),
  );
  return { run, passed: json.success && failedCases.length === 0, failedCases };
}

export function summarizeRepeat(outcomes: readonly RunOutcome[]): RepeatReport {
  const failing = new Map<string, number[]>();
  for (const { run, failedCases } of outcomes)
    for (const name of failedCases)
      failing.set(name, [...(failing.get(name) ?? []), run]);
  const passed = outcomes.filter((outcome) => outcome.passed).length;
  return {
    runs: outcomes.length,
    passed,
    passRate: outcomes.length === 0 ? 0 : passed / outcomes.length,
    outcomes: [...outcomes],
    failingCases: [...failing].map(([name, failedRuns]) => ({
      name,
      failedRuns,
    })),
  };
}

export function formatRepeatReport(report: RepeatReport): string {
  const percent = Math.round(report.passRate * 100);
  return [
    `Pass rate: ${report.passed} of ${report.runs} runs (${percent}%).`,
    ...report.failingCases.map(
      ({ name, failedRuns }) =>
        `  failed in ${failedRuns.length} of ${report.runs} (run ${failedRuns.join(", ")}): ${name}`,
    ),
  ].join("\n");
}

export function writeRepeatReport(results: string, runs: number): RepeatReport {
  const report = summarizeRepeat(
    runs === 1
      ? [readOutcome(join(results, "results.json"), 1)]
      : Array.from({ length: runs }, (_, index) =>
          readRunOutcome(results, index + 1),
        ),
  );
  writeFileSync(
    join(results, "repeat.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  return report;
}
