import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { E2E_PERFORMANCE_ENV, performanceFiles } from "./performance-mode.ts";
import { E2E_RESULTS_ENV, newE2eResultsDir } from "./results-dir.ts";

const root = await getWorkspaceRoot(import.meta.dirname);
const files = (await performanceFiles(import.meta.dirname)).map(
  (name) => `src/${name}`,
);
const results = newE2eResultsDir();
const report = join(results, "results.json");
const { exitCode } = await $({
  cwd: root,
  nothrow: true,
  stdio: "inherit",
  env: {
    ...process.env,
    [E2E_RESULTS_ENV]: results,
    [E2E_PERFORMANCE_ENV]: "1",
  },
})`pnpm e2e --project=desktop ${files}`;
if (exitCode !== 0) process.exit(exitCode ?? 1);
const result = JSON.parse(await readFile(report, "utf8")) as {
  numPassedTests: number;
  numTotalTests: number;
  success: boolean;
  testResults: unknown[];
};
if (
  !result.success ||
  result.testResults.length !== files.length ||
  result.numPassedTests !== result.numTotalTests
) {
  throw new Error(
    "The performance run requires all cases in its desktop files to execute and pass.",
  );
}
const bench = await $({
  cwd: root,
  nothrow: true,
  stdio: "inherit",
})`pnpm --filter @zotlit/obsidian bench`;
if (bench.exitCode !== 0) process.exit(bench.exitCode ?? 1);
