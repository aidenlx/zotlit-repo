#!/usr/bin/env node
import type { Outcome } from "#mutate";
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

import { copyWorkspace } from "./mutate-workspace.ts";

import { isErrnoException } from "#errno";
import { applyMutant, mutantsOf, outcomeOf } from "#mutate";
import { getPackageRoot, getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);
function stopTests(child: ReturnType<typeof spawn>) {
  if (child.pid === undefined) return;
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
    });
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (!isErrnoException(error, "ESRCH")) throw error;
    }
  }
}
const reportFields = {
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      message: Schema.String,
      assertionResults: Schema.Array(Schema.Struct({ status: Schema.String })),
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
    failedSuites:
      counts?.testResults
        .filter(
          (result) =>
            result.message.length > 0 ||
            result.assertionResults.some((test) => test.status === "failed"),
        )
        .map((result) => relative(project.dir, result.name)) ?? [],
    tests: counts?.testResults.map((result) => result.name) ?? [],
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

async function mutateFile(
  name: string,
  {
    reports,
    signal,
    listOnly,
  }: { reports: string; signal: AbortSignal; listOnly: boolean },
) {
  const input = realpathSync(
    resolve(process.env.INIT_CWD ?? process.cwd(), name),
  );
  const shown = relative(root, input);
  const owner = getPackageRoot(input);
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
  const original = readFileSync(file, "utf8");
  const mutants = mutantsOf(file, original);
  const suite = ["run"];
  const baseline = await runTests(project, suite, 600_000);
  if (baseline.outcome !== "survived" || baseline.tests.length === 0)
    throw new Error(
      `The full Vitest suite for ${shown} must pass before mutation (${[baseline.outcome, ...baseline.failedSuites].join(", ")}). Run pnpm --dir "${relative(root, owner)}" test.`,
    );
  const related = await runTests(
    project,
    ["related", "--run", "--passWithNoTests", file],
    600_000,
  );
  if (related.outcome !== "survived")
    throw new Error(
      `Vitest could not run the related tests for ${shown} (${related.outcome}).`,
    );
  const focused =
    related.tests.length > 0 && related.tests.length < baseline.tests.length;
  const counts: Record<Outcome, number> = {
    killed: 0,
    error: 0,
    timeout: 0,
    survived: 0,
  };
  const started = performance.now();
  for (const mutant of mutants) {
    writeFileSync(file, applyMutant(original, mutant));
    let outcome: Outcome = "survived";
    if (focused) {
      ({ outcome } = await runTests(
        project,
        ["run", ...related.tests],
        related.ms * 4 + 10_000,
      ));
    }
    if (outcome === "survived") {
      ({ outcome } = await runTests(project, suite, baseline.ms * 4 + 10_000));
    }
    counts[outcome]++;
    if (outcome !== "killed")
      console.log(
        `${shown}:${mutant.line}:${mutant.column} ${mutant.operator} ${outcome}`,
      );
  }
  console.log(
    `${shown}: ${mutants.length} mutants in ${Math.round((performance.now() - started) / 1000)} s: ${counts.killed} failed a test, ${counts.timeout} timed out, ${counts.error} runner errors, ${counts.survived} survived.`,
  );
  rmSync(copy, { recursive: true, force: true });
  if (counts.error + counts.timeout > 0) return 2;
  return counts.survived > 0 && !listOnly ? 1 : 0;
}

async function mutateFiles(files: string[], listOnly: boolean) {
  const scratch = join(root, ".scratch");
  mkdirSync(scratch, { recursive: true });
  const reports = mkdtempSync(join(scratch, "mutate-"));
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
    process.exit(130);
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
          signal: controller.signal,
          listOnly,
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

await yargs(hideBin(process.argv))
  .scriptName("pnpm mutate")
  .option("list-only", {
    type: "boolean",
    default: false,
    description: "Report survivors and accept them.",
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
    (args) => mutateFiles(args.files, args.listOnly),
  )
  .epilogue(
    "Exit codes: 0 = passed or survivors accepted with --list-only, 1 = survivors, 2 = usage, baseline or runner error, or timeout, 130 = interrupted.",
  )
  .help()
  .strict()
  .version(false)
  .wrap(null)
  .fail((message) => {
    console.error(message);
    process.exit(2);
  })
  .parseAsync();
