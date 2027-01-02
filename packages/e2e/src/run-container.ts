import { execFileSync, spawn } from "node:child_process";
import { chownSync, existsSync, mkdirSync, statSync } from "node:fs";
import { constants, loadavg } from "node:os";
import { resolve } from "node:path";
import { parseCLI } from "vitest/node";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  CONTAINER_JOURNEYS,
  EXIT_FULL_RUN,
  FULL_RUN_ENV,
  refuseFullRun,
  unfocusedJourneyRun,
} from "@zotlit/config/focused-run";
import {
  ADMISSION_DEADLINE_MS,
  DESKTOP_WAIT_ENV,
  EXIT_ADMISSION_BLOCKED,
  MEMORY_GATE_ENV,
  desktopStateDir,
  lastGateStart,
} from "@zotlit/config/memory-gate";
import { PAIRED_ZOTERO_ENV } from "@zotlit/scripts/fixture/paired-zotero";
import { admitMemoryRun } from "@zotlit/scripts/memory-admission";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import {
  IMAGE_ARCHIVE_ENV,
  docker,
  ensureImage,
  parseLauncherArgs,
  runImage,
  worktreeFiles,
} from "./container-launch.ts";
import {
  dockerCli,
  ensureWorktreeVolume,
  imageUses,
  passDiskGate,
  startOfRunGc,
  worktreeId,
  worktreeVolumeName,
} from "./disk-gc.ts";
import { GPU_ENV, renderingNotice } from "./gpu-mode.ts";
import { HOLD_ENV, HOLD_FILE } from "./hold-mode.ts";
import { E2E_PERFORMANCE_ENV, otherMachine } from "./performance-mode.ts";
import { formatRepeatReport, writeRepeatReport } from "./repeat-report.ts";
import {
  E2E_RESULTS_ENV,
  e2eResultsDir,
  publishE2eResultsDir,
} from "./results-dir.ts";
import {
  OWNER_LABEL,
  RUN_CONTAINER_CPUS,
  VNC_ENV,
  WORKTREE_LABEL,
  runContainerArgs,
} from "./run-container-args.ts";

const launcherArgs = hideBin(process.argv);
const help = yargs([])
  .scriptName("pnpm e2e")
  .usage("$0 [Vitest arguments]")
  .version(false)
  .option("image-tag", {
    type: "boolean",
    description: "Print the pinned image tag and exit",
  })
  .option("repeat", {
    type: "number",
    description:
      "Run the selected cases N times in one container start. Each run starts a new Obsidian, Zotero and vault, and writes its evidence to run-<n>/ in the evidence folder. The launcher prints the pass rate and the failing cases and writes them to repeat.json. The exit status is 1 when a run failed.",
  })
  .help()
  .epilogue(
    `The Run Container builds a pinned image when needed and runs Vitest in an isolated desktop. The guest copies tracked and unignored worktree files, including local changes, and the Tokenizer Build in packages/search-tokenizer/libraries/, so it needs no download. Pass Vitest file filters, --project, or -t directly.

The guest keeps node_modules in a volume of this worktree, zotlit-e2e-worktree-<arch>-u<uid>-<worktree id>, so a later run installs from it. All other files of the guest worktree, the vaults included, start new on each run. A run that starts while another run of the same worktree is live does not use this volume and installs again. \`docker volume rm\` of it resets the guest. The volume carries the worktree path as a label. When the worktree is removed, the wt pre-remove hook removes its volume, and \`pnpm e2e:gc\` removes the volumes of removed worktrees, old images and old temp folders. Each run starts with the same volume and image clean-up, and refuses to start with less than 15 GB of free disk (exit ${EXIT_ADMISSION_BLOCKED}).

The guests of all worktrees share one Turbo cache in the volume zotlit-e2e-turbo-<arch>-u<uid>, so a new worktree restores each build whose inputs another worktree built before. Turbo keeps it below the cacheMaxSize and cacheMaxAge of turbo.json. The hook and \`pnpm e2e:gc\` keep it. To reset it, run \`docker volume rm zotlit-e2e-turbo-${process.arch}-u${process.getuid?.() ?? 1000}\` while no run is live.

The volume zotlit-e2e-pnpm-<arch>-u<uid> holds what each guest would download or compile again: the packages, the pinned files of the Fixture by their SHA-256, and the compile cache of Node. To reset it, run \`docker volume rm zotlit-e2e-pnpm-${process.arch}-u${process.getuid?.() ?? 1000}\` while no run is live.

The image holds Zotero, Better BibTeX and the translators that their first start installs, which the Fixture copies. To build them again, run \`docker image rm $(pnpm --silent e2e --image-tag)\` and \`docker builder prune --all\`, which also clears the unused build cache of other projects.

An agent names one journey file and a case with -t, or holds the run, and does not repeat it. Another run of an agent exits ${EXIT_FULL_RUN}, unless ${FULL_RUN_ENV} is release or maintainer.

Set ${HOLD_ENV}=1 to inspect the guest while you write a journey. After each case and its afterEach hooks, the run writes ${HOLD_FILE} to the evidence folder and waits until you delete it. The file names the case, its state, the container, the open vault ids, and the Paired Zotero debugger port (null in the desktop project). \`docker exec <container> <command>\` runs in the guest copy of the worktree with the guest's display and Obsidian CLI socket; /results is the evidence folder.

Set ${GPU_ENV}=1 to let Obsidian draw on the GPU of this Mac, to test WebGL or to profile drawing. WebGPU gets no adapter, because the Vulkan driver of OrbStack has no robustBufferAccess: test it in the Obsidian of the host. It needs OrbStack 2.3.0 or later. Obsidian must reach the GPU, or the run fails at its start. Zotero draws in software in each run. Check a result that CI must repeat without it.

Set ${VNC_ENV}=<port> to watch over VNC at 127.0.0.1. Evidence goes to .scratch/e2e-results or the folder named in ${E2E_RESULTS_ENV}.

Set ${PAIRED_ZOTERO_ENV}=10 or 9 to run the paired project on Zotero 10 or 9. The default is Zotero 11. Each version has its own image.

Set ${IMAGE_ARCHIVE_ENV}=<path> to load a saved image when the local image is absent and save the pinned image when the archive is absent or the loaded archive did not contain it.

Set ${DESKTOP_WAIT_ENV}=<duration> to change the Memory Gate admission deadline (default ${ADMISSION_DEADLINE_MS / 60_000} min). Exit ${EXIT_ADMISSION_BLOCKED} means blocked at admission.

\`pnpm e2e:performance\` sets ${E2E_PERFORMANCE_ENV}=1 to enforce the timing limits. It starts only on the reference machine and while no other admitted run is running. It exits ${EXIT_ADMISSION_BLOCKED} with no verdict on another machine, or when another run starts beside it. The launcher returns the run's exit status.`,
  );
if (launcherArgs.length === 1 && ["--help", "-h"].includes(launcherArgs[0]!)) {
  help.showHelp("log");
  process.exit(0);
}

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);

const image = runImage(workspaceRoot);
if (launcherArgs.length === 1 && launcherArgs[0] === "--image-tag") {
  console.log(image.tag);
  process.exit(0);
}
const parsed = parseLauncherArgs(launcherArgs);
if (parsed.kind === "usage") {
  console.error(`pnpm e2e: ${parsed.message} See pnpm e2e --help.`);
  process.exit(2);
}
const { repeat, vitestArgs } = parsed;
const selection = parseCLI(["vitest", "run", ...vitestArgs], {
  allowUnknownOptions: true,
});
const unfocused = unfocusedJourneyRun(CONTAINER_JOURNEYS, {
  files: selection.filter,
  testName: selection.options.testNamePattern,
  held: Boolean(process.env[HOLD_ENV]),
  repeat,
});
if (unfocused) refuseFullRun(unfocused);

const performanceRun = process.env[E2E_PERFORMANCE_ENV] === "1";
function reportNoVerdict(reason: string) {
  console.error(
    `No verdict on the timing limits: ${reason} Exit ${EXIT_ADMISSION_BLOCKED}.`,
  );
  process.exitCode = EXIT_ADMISSION_BLOCKED;
}
function reportLoad(when: string) {
  console.log(
    `Load average ${when} the run: ${loadavg()
      .map((load) => load.toFixed(2))
      .join(" ")}`,
  );
}
if (performanceRun) {
  const other = otherMachine({
    model:
      process.platform === "darwin"
        ? execFileSync("sysctl", ["-n", "hw.model"], {
            encoding: "utf8",
          }).trim()
        : `${process.platform} ${process.arch}`,
    dockerCpus: Number(docker(["info", "--format", "{{.NCPU}}"])),
  });
  if (other) {
    reportNoVerdict(other);
    process.exit();
  }
}

function removeStaleRuns(worktree: string): number {
  const rows = docker([
    "ps",
    "--all",
    "--filter",
    `label=${WORKTREE_LABEL}=${worktree}`,
    "--format",
    `{{.ID}} {{.Label "${OWNER_LABEL}"}}`,
  ]);
  if (!rows) return 0;
  let live = 0;
  for (const row of rows.split("\n")) {
    const [id, owner] = row.split(" ");
    const pid = Number(owner);
    if (!id || !Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
      live++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH")
        docker(["rm", "--force", id]);
      else live++;
    }
  }
  return live;
}

const vnc = process.env[VNC_ENV];
if (
  vnc !== undefined &&
  (!Number.isInteger(Number(vnc)) || Number(vnc) < 1 || Number(vnc) > 65_535)
)
  throw new Error(`Set ${VNC_ENV} to a local TCP port (1–65535).`);

try {
  const removed = startOfRunGc(dockerCli, {
    currentTag: image.tag,
    pathExists: existsSync,
    uses: imageUses(
      desktopStateDir(),
      Temporal.Now.instant().epochMilliseconds,
    ),
  });
  if (removed.length > 0)
    console.log(`Removed old e2e data: ${removed.join(", ")}`);
} catch (error) {
  console.warn(
    `warning: skipped the e2e clean-up: ${(error as Error).message}`,
  );
}
passDiskGate("pnpm e2e", workspaceRoot);

const admitted = await admitMemoryRun({
  alone: performanceRun,
  width: RUN_CONTAINER_CPUS,
});
if (performanceRun && !admitted) {
  reportNoVerdict(
    `the Memory Gate was skipped, so nothing shows that this run is alone. Run it without ${MEMORY_GATE_ENV}=off and outside another gated command.`,
  );
  process.exit();
}
const gateStart = lastGateStart();
if (performanceRun) reportLoad("before");

const worktree = worktreeId(workspaceRoot);
const liveRuns = removeStaleRuns(worktree);
ensureImage(image);
const files = worktreeFiles(workspaceRoot);
const results = resolve(e2eResultsDir());
const createdResults = mkdirSync(results, { recursive: true });
publishE2eResultsDir(results);
console.log(`E2E evidence: ${results}`);
console.log(renderingNotice(process.env));

const uid = process.getuid?.() ?? 1000;
const gid = process.getgid?.() ?? 1000;
const resultsOwner = statSync(results);
const runtimeUid =
  uid !== 0 ? uid : resultsOwner.uid !== 0 ? resultsOwner.uid : 1000;
const runtimeGid =
  gid !== 0 ? gid : resultsOwner.gid !== 0 ? resultsOwner.gid : 1000;
if (uid === 0 && createdResults) chownSync(results, runtimeUid, runtimeGid);
if (liveRuns > 0)
  console.log(
    "Another run of this worktree is live, so this run starts without the worktree volume.",
  );
const worktreeVolume = worktreeVolumeName(
  process.arch,
  runtimeUid,
  workspaceRoot,
);
if (liveRuns === 0)
  ensureWorktreeVolume(dockerCli, worktreeVolume, workspaceRoot);

const child = spawn(
  "docker",
  runContainerArgs({
    uid: runtimeUid,
    gid: runtimeGid,
    worktree,
    ownerPid: process.pid,
    workspaceRoot,
    results,
    arch: process.arch,
    worktreeVolume: liveRuns > 0 ? undefined : worktreeVolume,
    repeat,
    hostEnv: process.env,
    vnc,
    cpus: performanceRun
      ? undefined
      : Math.min(
          RUN_CONTAINER_CPUS,
          Number(docker(["info", "--format", "{{.NCPU}}"])),
        ),
    imageTag: image.tag,
    vitestArgs,
  }),
  { stdio: ["pipe", "inherit", "inherit"] },
);
child.stdin.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") console.error(error.message);
});
child.stdin.end(files);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? 128 + (signal ? constants.signals[signal] : 0);
  if (
    (repeat > 1 || launcherArgs.some((arg) => arg.startsWith("--repeat"))) &&
    signal === null
  )
    console.log(formatRepeatReport(writeRepeatReport(results, repeat)));
  if (!performanceRun) return;
  reportLoad("after");
  if (String(lastGateStart()) !== String(gateStart))
    reportNoVerdict(
      "another run started during the measurement. Run it again.",
    );
});
