import type { E2eCase, RunIssue } from "#e2e-report";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { failedTurboTasks, failedVitestCases } from "#ci-log";
import { githubE2eIssues, lastPassingCommit } from "#e2e-issues";
import {
  commitRange,
  E2E_RUN_ISSUE,
  failureLine,
  MEMORY_GATE_ISSUE,
  onSystem,
  readFailedE2eCases,
  reportE2eFailure,
  TEST_RUN_ISSUE,
} from "#e2e-report";

interface NightlyRun {
  name: string;
  workflow: string;
  directory: string;
  evidence: string;
  issue: RunIssue;
  cases: (directory: string, log: string) => Promise<E2eCase[]>;
}

const RUNS = {
  e2e: {
    name: "nightly End-to-end Run",
    workflow: "nightly-e2e.yml",
    directory: "nightly-e2e",
    evidence: "the log and evidence",
    issue: E2E_RUN_ISSUE,
    cases: (directory) => readFailedE2eCases(join(directory, "evidence")),
  },
  tests: {
    name: "Nightly Test Run",
    workflow: "nightly-tests.yml",
    directory: "nightly-tests",
    evidence: "the log of each step",
    issue: TEST_RUN_ISSUE,
    cases: (_directory, log) =>
      Promise.resolve(
        failedTurboTasks(log).map((task) => ({
          id: task,
          title: task,
          message: "",
        })),
      ),
  },
  "memory-gate": {
    name: "nightly memory gate of the search index",
    workflow: "nightly-e2e.yml",
    directory: "nightly-memory-gate",
    evidence: "the log",
    issue: MEMORY_GATE_ISSUE,
    cases: (_directory, log) =>
      Promise.resolve(
        failedVitestCases(log).map((test) => ({
          id: test,
          title: test,
          message: "",
        })),
      ),
  },
} as const satisfies Record<string, NightlyRun>;

const { values } = parseArgs({
  options: {
    run: { type: "string", default: "e2e" },
    "per-system": { type: "boolean", default: false },
  },
});
if (!(values.run in RUNS)) {
  throw new Error(`--run must be one of ${Object.keys(RUNS).join(", ")}.`);
}
const nightly: NightlyRun = RUNS[values.run as keyof typeof RUNS];

const {
  GITHUB_REPOSITORY: repository,
  GITHUB_SHA: commit,
  GITHUB_SERVER_URL: server,
  GITHUB_RUN_ID: run,
  RUNNER_TEMP: temp,
  RUNNER_OS: system,
} = process.env;
if (!repository || !commit || !server || !run || !temp) {
  throw new Error(`Report the ${nightly.name} from GitHub Actions.`);
}

const directory = join(temp, nightly.directory);
await mkdir(directory, { recursive: true });
const log = await readFile(join(directory, "console.log"), "utf8");
const issues = githubE2eIssues(directory);
const range = await lastPassingCommit({
  directory,
  repository,
  workflow: nightly.workflow,
}).then(
  (lastPass) => commitRange({ server, repository, commit, lastPass }),
  (error: unknown) =>
    `The report could not read the last passing night: ${String(error)}`,
);
const failed = await nightly.cases(directory, log);
const { cases, runIssue } =
  values["per-system"] && system
    ? onSystem(system, failed, nightly.issue)
    : { cases: failed, runIssue: nightly.issue };
try {
  const urls = await reportE2eFailure(issues, repository, {
    runIssue,
    introduction: [
      failureLine({ name: nightly.name, system, commit }),
      "",
      range,
      "",
    ],
    evidence: `The [Actions run](${server}/${repository}/actions/runs/${run}) contains ${nightly.evidence}.`,
    log,
    cases,
  });
  console.log(urls.join("\n"));
} finally {
  await rm(join(directory, "issue-body.md"), { force: true });
}
