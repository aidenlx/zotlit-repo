#!/usr/bin/env node

import type { GateHalf, GateStep } from "#gate-halves";
import { Effect } from "effect";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import type { LogEntry, Options, ProcessPromise } from "zx";
import { $ } from "zx";

import {
  EXIT_ADMISSION_BLOCKED,
  MEMORY_GATE_ADMITTED_ENV,
  passMemoryGateOrExit,
} from "@zotlit/config/memory-gate";

import { affectedBase, DEFAULT_AFFECTED_REF } from "#affected-base";
import { isAgentDocsOnly, verifyAgentDocs } from "#agent-docs";
import { EXIT_LEASE_ENDED } from "#desktop-slot";
import { gateSteps } from "#gate-halves";
import {
  EXIT_REMOTE_CACHE_AUTH,
  REMOTE_CACHE_AUTH_HELP,
  teeGateOutput,
} from "#gate-output";
import {
  GATE_SHARD_FLAG,
  GATE_SHARD_TAG,
  isLastShard,
  linuxOnlyWorkspaces,
  parseGateShard,
  shardTestArgs,
  SHIPPED_APPS,
} from "#gate-shards";
import { checkGenerated } from "#generated-artifacts";
import { getWorkspaceRoot } from "#package-roots";

const EXIT_USAGE = 2;
const CI_CONTINUE = "--continue=dependencies-successful";
const VERIFY_LOG = join(".scratch", "verify.log");
const ELECTRON_MISSING =
  "no Electron binary. Run `node node_modules/electron/install.js` in apps/obsidian, or set ZOTLIT_TEST_ELECTRON_PATH.";
const {
  release,
  local,
  pr,
  shard,
  shipped,
  tests,
  all,
  base: baseRef,
} = await yargs(hideBin(process.argv))
  .scriptName("pnpm verify")
  .usage(
    "$0 [--local | --pr [--shard <index>/<total>] [--shipped] | --tests | --release] [--all | --base <ref>]",
  )
  .version(false)
  .option("local", {
    type: "boolean",
    describe: `Only the half that runs before a push: ${gateSteps("local").join(", ")}`,
  })
  .option("pr", {
    type: "boolean",
    describe: `Only the half that runs on the record PR: ${gateSteps("pr").join(", ")}`,
  })
  .option("shard", {
    type: "string",
    describe: `With --pr: the tests of one shard, such as 1/3`,
    coerce: (value: string) => {
      const parsed = parseGateShard(value);
      if (!parsed)
        throw new Error(
          `${GATE_SHARD_FLAG} takes <index>/<total>, such as 1/3; it got ${JSON.stringify(value)}.`,
        );
      return parsed;
    },
  })
  .option("shipped", {
    type: "boolean",
    describe: `With --pr: only the tests of the shipped code, ${SHIPPED_APPS.join(", ")} and the workspace packages in their dependencies, as the Nightly Test Run does on macOS and Windows`,
  })
  .option("tests", {
    type: "boolean",
    describe:
      "Only the Test step: the tests of the changed packages and of the packages that depend on them",
  })
  .option("all", {
    type: "boolean",
    describe:
      "Check every package, not only the changed packages and their dependents, as the Nightly Test Run does",
  })
  .option("base", {
    type: "string",
    describe: `Measure the changed packages from the merge base with this ref (default ${DEFAULT_AFFECTED_REF}), such as the integration branch of a ticket`,
  })
  .option("release", {
    type: "boolean",
    describe:
      "Every package, then the End-to-end Run, Start-up, Obsidian guideline review, Publish shell and the Search Tokenizer in the Resource Pack",
  })
  .conflicts("local", ["pr", "release", "tests"])
  .conflicts("pr", ["release", "tests"])
  .conflicts("release", ["tests", "base", "all"])
  .conflicts("all", "base")
  .implies("shard", "pr")
  .implies("shipped", "pr")
  .strict()
  .demandCommand(0, 0)
  .epilogue(
    `Without --release or --all, the gate covers the packages that differ from the merge base with ${DEFAULT_AFFECTED_REF} (or --base), and their dependents. A branch that changes only agent docs runs Format only.

The full output is also written to ${VERIFY_LOG}. A passing task prints nothing; a failed task prints its whole log.

A package's test task joins a shard before the last through the task tag ${GATE_SHARD_TAG}<index> in its turbo.json. The last shard runs every other test task, the root test tasks and Bundle. With --shipped, each shard leaves out the test tasks of the other workspaces and the root, and the last shard leaves out Bundle. With --pr, a failed test task leaves the other tasks of its shard running (${CI_CONTINUE}), so one CI run reports every failed package; a local run stops at the first failure.

Exit codes:
  0    passed
  1    a step failed
  ${EXIT_USAGE}    usage error
  ${EXIT_ADMISSION_BLOCKED}   the Memory Gate or the Disk Gate did not admit the tests; blocked, not a failure
  ${EXIT_LEASE_ENDED}   the Lease of a run ended
  ${EXIT_REMOTE_CACHE_AUTH}   ${REMOTE_CACHE_AUTH_HELP}`,
  )
  .fail((message, error) => {
    console.error(`verify: ${message || error.message}`);
    process.exit(EXIT_USAGE);
  })
  .parseAsync();
const halves: readonly GateHalf[] = local
  ? ["local"]
  : pr || tests
    ? ["pr"]
    : ["local", "pr"];
const ci = process.env.GITHUB_ACTIONS === "true";

const root = await getWorkspaceRoot(import.meta.dirname);
const output = teeGateOutput(join(root, VERIFY_LOG), () => {
  if (!ci) void running?.kill();
});
const base =
  release || all
    ? undefined
    : await affectedBase(root, baseRef ?? DEFAULT_AFFECTED_REF);
if (baseRef && !base) {
  console.error(`verify: no merge base of HEAD and ${baseRef}`);
  process.exit(EXIT_USAGE);
}
const scope = base ? ["--affected"] : [];
const env = base ? { ...process.env, TURBO_SCM_BASE: base } : process.env;
let running: ProcessPromise | undefined;
const forward = (entry: LogEntry) => {
  if (entry.kind === "stdout") process.stdout.write(entry.data);
  else if (entry.kind === "stderr") process.stderr.write(entry.data);
};
const shell =
  (options: Partial<Options> = {}) =>
  (pieces: TemplateStringsArray, ...values: unknown[]) =>
    (running = $({ cwd: root, env, log: forward, ...options })(
      pieces,
      ...values,
    ));
function sh(pieces: TemplateStringsArray, ...values: unknown[]): ProcessPromise;
function sh(
  options: Partial<Options>,
): (pieces: TemplateStringsArray, ...values: unknown[]) => ProcessPromise;
function sh(
  first: TemplateStringsArray | Partial<Options>,
  ...values: unknown[]
) {
  return Array.isArray(first)
    ? shell()(first as TemplateStringsArray, ...values)
    : shell(first as Partial<Options>);
}

const generatedRun = {
  regenerate: (tasks: readonly string[]) => sh`pnpm exec turbo run ${tasks}`,
  status: async (paths: readonly string[]) =>
    (await $({ cwd: root, quiet: true })`git status --porcelain -- ${paths}`)
      .stdout,
};

const changed = base
  ? (
      await $({ cwd: root, quiet: true })`git diff --name-only ${base} HEAD`
    ).stdout
      .split("\n")
      .filter(Boolean)
  : [];
const agentDocsOnly = isAgentDocsOnly(changed);
const planned = new Set<GateStep>(
  tests
    ? ["Test"]
    : halves.flatMap((half) => gateSteps(half, { agentDocsOnly })),
);

await gateStep("Format", () => sh`pnpm exec oxfmt --check`);

if (agentDocsOnly && !tests) {
  await verifyAgentDocs({
    step: gateStep,
    generated: () => checkGenerated(changed, generatedRun),
    guides: () => sh`pnpm lint:agent-guides`,
  });
  console.log("\nOnly agent docs changed, so the other checks skip.");
  process.exit(0);
}

await localSteps();
await ciSteps();

if (release) {
  await releaseRuns();
  await step("Obsidian guideline review", () => sh`pnpm review`);
  await step("Publish shell", () => sh`pnpm release:check-shell`);
  await step(
    "Search Tokenizer in the Resource Pack",
    () => sh`node apps/resources/scripts/tokenizer-release.ts`,
  );
}

async function localSteps(): Promise<void> {
  await gateStep("Generated artifacts", () =>
    checkGenerated("all", generatedRun),
  );

  await gateStep("Lint", async () => {
    await sh`pnpm lint ${ci ? ["--", "-f", "github"] : []}`;
    await sh`pnpm exec turbo run typecheck --filter=@zotlit/e2e ${scope}`;
  });

  await gateStep(
    "Snapshot size",
    () => sh`node packages/scripts/scripts/snapshot-size.ts`,
  );

  await gateStep(
    "Record risk",
    () => sh`node packages/scripts/scripts/check-record-risk.ts`,
  );

  await gateStep(
    "Record file",
    () => sh`node packages/scripts/scripts/check-record-file.ts`,
  );
}

async function ciSteps(): Promise<void> {
  const last = !shard || isLastShard(shard);
  await gateStep("Test", async () => {
    const admitted = await Effect.runPromise(passMemoryGateOrExit());
    const electron = electronEnv();
    const gated = sh({
      env: {
        ...env,
        ...electron,
        ...(admitted ? { [MEMORY_GATE_ADMITTED_ENV]: "1" } : {}),
      },
    });
    const run =
      electron.ZOTLIT_TEST_ELECTRON_PATH && ci && process.platform === "linux"
        ? [
            "xvfb-run",
            "--auto-servernum",
            "--server-args=-screen 0 1920x1080x24",
            "pnpm",
          ]
        : ["pnpm"];
    const excluded = shipped ? await linuxOnlyWorkspaces(root) : [];
    await gated`${run} exec turbo run ${shardTestArgs(shard ?? { index: 1, total: 1 }, { excluded })} ${scope} ${pr ? [CI_CONTINUE] : []} --concurrency=${ci ? 1 : 2}`;
  });

  if (last && !shipped) {
    await gateStep("Bundle", () => sh`pnpm check:bundle`);
  }
}

async function releaseRuns(): Promise<void> {
  await step("End-to-end Run", async () => {
    if (ci) {
      console.log("The End-to-end Run ran before publishing in pnpm release.");
      return;
    }
    await sh`pnpm e2e`;
  });
  await step("Start-up", async () => {
    if (ci) {
      console.log("The start-up gate is desktop-only and ran in pnpm release.");
      return;
    }
    await sh`pnpm --filter @zotlit/e2e measure:startup --check`;
  });
}

function electronEnv(): { ZOTLIT_TEST_ELECTRON_PATH?: string } {
  if (ci && !pr) return {};
  const binary = process.env.ZOTLIT_TEST_ELECTRON_PATH ?? installedElectron();
  if (binary) return { ZOTLIT_TEST_ELECTRON_PATH: binary };
  if (ci)
    throw new Error(
      `The Electron renderer tests need an Electron binary: ${ELECTRON_MISSING}`,
    );
  console.log(`The Electron renderer tests skip: ${ELECTRON_MISSING}`);
  return {};
}

function installedElectron(): string | null {
  try {
    const binary: unknown = createRequire(
      join(root, "apps/obsidian/package.json"),
    )("electron");
    return typeof binary === "string" && existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

async function gateStep(
  name: GateStep,
  run: () => Promise<unknown>,
): Promise<void> {
  if (planned.has(name)) await step(name, run);
}

async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  console.log(`\n▸ ${name}`);
  try {
    await run();
    stopOnRemoteCacheAuth();
  } catch (error) {
    stopOnRemoteCacheAuth();
    if (error instanceof Error && !("exitCode" in error)) {
      console.error(error.message);
    }
    console.error(`\n✖ ${name} failed. Full log: ${output.path}`);
    const code =
      error instanceof Error && "exitCode" in error ? error.exitCode : 1;
    process.exit(
      code === EXIT_ADMISSION_BLOCKED || code === EXIT_LEASE_ENDED ? code : 1,
    );
  }
}

function stopOnRemoteCacheAuth(): void {
  if (ci || !output.authFailed()) return;
  console.error(`\n✖ ${REMOTE_CACHE_AUTH_HELP}`);
  process.exit(EXIT_REMOTE_CACHE_AUTH);
}
