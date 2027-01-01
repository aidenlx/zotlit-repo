import { readFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { $ } from "zx";

import { CONTAINER_JOURNEYS, refuseFullRun } from "@zotlit/config/focused-run";
import { EXIT_ADMISSION_BLOCKED } from "@zotlit/config/memory-gate";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { docker } from "./container-launch.ts";
import { worktreeId } from "./disk-gc.ts";
import { E2E_PERFORMANCE_ENV, performanceFiles } from "./performance-mode.ts";
import { E2E_RESULTS_ENV, newE2eResultsDir } from "./results-dir.ts";
import { WORKTREE_LABEL } from "./run-container-args.ts";
import { BUSY_LOAD_LIMIT } from "./startup-record.ts";

refuseFullRun({
  command: "pnpm e2e:performance",
  reason:
    "This run starts each desktop journey with a timing limit, and then all the benchmarks.",
  instead: CONTAINER_JOURNEYS.instead,
});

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
const runs = [
  "ps",
  "--all",
  "--quiet",
  "--filter",
  `label=${WORKTREE_LABEL}=${worktreeId(root)}`,
];
const settled = () => docker(runs) === "" && loadavg()[0]! < BUSY_LOAD_LIMIT;
for (let wait = 0; !settled(); wait++) {
  if (wait === 60) {
    console.error(
      `No verdict on the benchmark limits: the machine did not settle in 5 min (load ${loadavg()[0]!.toFixed(2)}). Exit ${EXIT_ADMISSION_BLOCKED}.`,
    );
    process.exit(EXIT_ADMISSION_BLOCKED);
  }
  await sleep(5_000);
}
console.log(`Load average before the benchmarks: ${loadavg()[0]!.toFixed(2)}`);
const bench = await $({
  cwd: root,
  nothrow: true,
  stdio: "inherit",
})`pnpm --filter @zotlit/obsidian bench`;
if (bench.exitCode !== 0) process.exit(bench.exitCode ?? 1);
