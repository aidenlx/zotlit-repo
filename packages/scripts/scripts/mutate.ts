#!/usr/bin/env node
import { Schema } from "effect";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import type { JsonTestResults } from "vitest/node";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { refuseFullRun } from "@zotlit/config/focused-run";
import {
  EXIT_ADMISSION_BLOCKED,
  MEMORY_GATE_ADMITTED_ENV,
} from "@zotlit/config/memory-gate";
import { TEST_WORKERS } from "@zotlit/config/vitest";
import { runStryker } from "@zotlit/scripts/mutation";

import { copyWorkspace } from "./mutate-workspace.ts";

import { admitMemoryRun } from "#memory-admission";
import { outcomeOf } from "#mutate";
import { getPackageRoot, getWorkspaceRoot } from "#package-roots";
import { killGroup } from "#process-group";
import { exitHold } from "#slot-run";

const root = await getWorkspaceRoot(import.meta.dirname);
const cwd = process.env.INIT_CWD ?? process.cwd();

function stopTests(child: ReturnType<typeof spawn>) {
  if (child.pid === undefined) return;
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
    });
  else killGroup(child.pid);
}
const reportFields = {
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      message: Schema.String,
      assertionResults: Schema.Array(
        Schema.Struct({
          status: Schema.String,
          fullName: Schema.optionalKey(Schema.String),
          failureMessages: Schema.optionalKey(
            Schema.NullOr(Schema.Array(Schema.String)),
          ),
        }),
      ),
    }),
  ),
  numFailedTests: Schema.Finite,
  numFailedTestSuites: Schema.Finite,
} satisfies Partial<Record<keyof JsonTestResults, Schema.Top>>;

const decodeReport = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct(reportFields)),
);
const decodeManifest = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      scripts: Schema.optionalKey(
        Schema.Struct({ test: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);

async function runTests(
  project: { dir: string; args: string[]; report: string; signal: AbortSignal },
  selection: string[],
  timeout: number,
) {
  const { report, signal } = project;
  rmSync(report, { force: true });
  const started = performance.now();
  const pnpm = process.env.npm_execpath ?? "pnpm";
  const [bin, ...prefix]: [string, ...string[]] = /\.[cm]?js$/u.test(pnpm)
    ? [process.execPath, pnpm]
    : [pnpm];
  const vitest =
    process.platform === "win32"
      ? ["vitest"]
      : ["sh", "-c", 'vitest "$@" || exit $?', "vitest"];
  const child = spawn(
    bin,
    [
      ...prefix,
      "exec",
      ...vitest,
      ...selection,
      ...project.args,
      "--bail",
      "1",
      "--reporter",
      "json",
      "--outputFile",
      report,
    ],
    {
      cwd: project.dir,
      env: {
        ...process.env,
        INIT_CWD: project.dir,
        PWD: project.dir,
        PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
      },
      stdio: "ignore",
      detached: process.platform !== "win32",
    },
  );
  const stop = () => stopTests(child);
  signal.addEventListener("abort", stop);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeout);
  try {
    await once(child, "close");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
  const ms = performance.now() - started;
  const counts = existsSync(report)
    ? decodeReport(readFileSync(report, "utf8"))
    : undefined;
  return {
    ms,
    assertions: counts?.testResults.flatMap((suite) =>
      suite.assertionResults.filter(
        ({ status }) => status === "passed" || status === "failed",
      ),
    ),
    outcome: outcomeOf({
      exitCode: child.exitCode,
      timedOut,
      failed: counts && counts.numFailedTests + counts.numFailedTestSuites,
    }),
  };
}

function projectAt(dir: string) {
  const manifest = join(dir, "package.json");
  const { scripts } = decodeManifest(readFileSync(manifest, "utf8"));
  const command = scripts?.test?.trim().split(/\s+/u);
  if (command && command[0] !== "vitest")
    throw new Error(
      `pnpm mutate supports Vitest packages. Run the owning package's tests with pnpm --dir "${relative(root, dir)}" test.`,
    );
  try {
    createRequire(manifest).resolve("vitest/package.json");
  } catch {
    throw new Error(
      `pnpm mutate needs Vitest in ${relative(root, dir)}. Install its test dependencies or run the package's own test command.`,
    );
  }
  const args = command?.slice(command[1] === "run" ? 2 : 1) ?? [];
  return { args };
}

const ONE_FILE_RUN_WIDTH = 2;

async function admitAllTestRuns(width: number) {
  if (await admitMemoryRun({ width }))
    process.env[MEMORY_GATE_ADMITTED_ENV] = "1";
}

interface RetainedCase {
  test: string;
  line: string;
  before: string;
  after: string;
}

async function checkRetained(
  project: Parameters<typeof runTests>[0],
  file: string,
  { test, line, before, after }: RetainedCase,
) {
  const original = readFileSync(file, "utf8");
  if (!before || before === after || original.split(before).length !== 2)
    throw new Error(
      "Give one unique source fragment and a different replacement.",
    );
  const location = `${relative(cwd, test)}:${line}`;
  const selection = ["run", `${relative(getPackageRoot(test), test)}:${line}`];
  await admitAllTestRuns(ONE_FILE_RUN_WIDTH);
  const baseline = await runTests(project, selection, 600_000);
  if (
    baseline.outcome !== "survived" ||
    baseline.assertions?.length !== 1 ||
    baseline.assertions[0]?.status !== "passed"
  )
    throw new Error(
      `Select one passing test with --retained file.test.ts:line (${location}).`,
    );
  writeFileSync(
    file,
    original.replace(before, () => after),
  );
  const result = await runTests(project, selection, baseline.ms * 4 + 10_000);
  if (result.outcome === "survived") {
    console.log(`${location}: the mutation survived the retained test.`);
    return 1;
  }
  const assertion = result.assertions?.[0];
  if (
    result.outcome === "timeout" ||
    assertion?.failureMessages?.some((message) =>
      /^(?:Test|Hook)TimeoutError:/u.test(message),
    )
  )
    throw new Error(`${location}: the retained test timed out after mutation.`);
  if (
    result.outcome !== "killed" ||
    result.assertions?.length !== 1 ||
    assertion?.status !== "failed" ||
    assertion.fullName !== baseline.assertions[0].fullName
  )
    throw new Error(
      `${location}: the mutation did not produce a test failure. Check the replacement and runner.`,
    );
  console.log(`${location}: passed before the mutation and failed after it.`);
  return 0;
}

async function mutateFile(
  name: string,
  {
    reports,
    subprocess,
    signal,
    retained,
  }: {
    reports: string;
    subprocess: boolean;
    signal: AbortSignal;
    retained?: RetainedCase | undefined;
  },
) {
  const input = realpathSync(resolve(cwd, name));
  const owner = getPackageRoot(retained?.test ?? input);
  const runner = projectAt(owner);
  const workspace = await getWorkspaceRoot(owner);
  const copy = join(reports, "workspace");
  const file = copyWorkspace(workspace, copy, input);
  const project = {
    ...runner,
    dir: join(copy, relative(workspace, owner)),
    report: join(reports, "report.json"),
    signal,
  };
  if (retained) return checkRetained(project, file, retained);
  const config = runner.args.indexOf("--config");
  await admitAllTestRuns(TEST_WORKERS);
  await runStryker(project.dir, file, {
    subprocess,
    configFile: config < 0 ? undefined : runner.args[config + 1],
  });
  rmSync(copy, { recursive: true, force: true });
  return 0;
}

async function mutateFiles(
  files: string[],
  subprocess: boolean,
  retained?: RetainedCase,
) {
  const scratch = join(root, ".scratch");
  mkdirSync(scratch, { recursive: true });
  const reports = mkdtempSync(join(scratch, "mutate-"));
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
    exitHold(130);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const cleanUp = () => rmSync(reports, { recursive: true, force: true });
  process.once("exit", cleanUp);
  for (const signal of signals) process.once(signal, interrupt);
  try {
    let code = 0;
    for (const file of files)
      code = Math.max(
        code,
        await mutateFile(file, {
          reports,
          subprocess,
          signal: controller.signal,
          retained,
        }),
      );
    process.exitCode = code;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
    process.off("exit", cleanUp);
    cleanUp();
  }
}

function usageError(message: string): never {
  console.error(message);
  process.exit(2);
}

await yargs(hideBin(process.argv))
  .scriptName("pnpm mutate")
  .option("subprocess", {
    type: "boolean",
    default: false,
    description: "Use the Stryker command runner for child Node processes.",
  })
  .option("list-only", {
    type: "boolean",
    default: false,
    description:
      "Accepted for compatibility. Exploratory runs always report survivors.",
  })
  .option("retained", {
    type: "string",
    description:
      "Run only this retained Vitest case (file.test.ts:line) against one replacement.",
    implies: "replace",
  })
  .option("replace", {
    type: "string",
    nargs: 2,
    array: true,
    description:
      "Replace a unique source fragment with the wrong result for --retained.",
    implies: "retained",
  })
  .command(
    "$0 <files..>",
    "Run mutations in a copy of a Vitest workspace.",
    (cli) =>
      cli.positional("files", {
        type: "string",
        array: true,
        demandOption: true,
      }),
    (args) => {
      if (args.retained === undefined) {
        refuseFullRun({
          command: "pnpm mutate",
          reason: "This run starts the tests again for each mutation.",
          instead:
            "pnpm mutate <source> --retained <file.test.ts:line> --replace '<original>' '<wrong>'",
        });
        return mutateFiles(args.files, args.subprocess);
      }
      const colon = args.retained.lastIndexOf(":");
      const line = args.retained.slice(colon + 1);
      const usage = `Invalid --retained "${args.retained}". Give one source file, --retained file.test.ts:line and --replace <before> <after>.`;
      if (
        args.listOnly ||
        args.subprocess ||
        colon < 1 ||
        !/^\d+$/u.test(line) ||
        args.files.length !== 1 ||
        args.replace?.length !== 2
      )
        usageError(usage);
      let test: string;
      try {
        test = realpathSync(resolve(cwd, args.retained.slice(0, colon)));
      } catch {
        usageError(`Cannot resolve the test file. ${usage}`);
      }
      const [before, after] = args.replace;
      return mutateFiles(args.files, false, {
        test,
        line,
        before: before!,
        after: after!,
      });
    },
  )
  .epilogue(
    `Exit codes: 0 = completed report or verified retained case, 1 = retained case missed the specified fault, 2 = usage, baseline or runner error, or timeout, ${EXIT_ADMISSION_BLOCKED} = blocked by the Memory Gate, not a failure, 130 = interrupted.`,
  )
  .help()
  .strict()
  .version(false)
  .wrap(null)
  .fail(usageError)
  .parseAsync();
