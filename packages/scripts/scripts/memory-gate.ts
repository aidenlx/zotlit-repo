#!/usr/bin/env node

import { Effect } from "effect";
import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  ADMISSION_DEADLINE_MS,
  DESKTOP_DIR_ENV,
  DESKTOP_WAIT_ENV,
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  describeMacosMemory,
  largestHolders,
  macosCritical,
  macosVerdict,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  memoryVerdict,
  readMacosMemory,
} from "@zotlit/config/memory-gate";
import {
  endRun,
  finishEndedRuns,
  GUARD_POLL_MS,
  guardMessage,
  processTree,
  runToEnd,
} from "@zotlit/config/memory-guard";

import { admitMemoryRun } from "#memory-admission";

const EXIT_USAGE = 2;

const epilogue = `The Memory Gate admits a heavy run in arrival order while the OS reports memory to spare. On macOS a run waits while memory pressure is above normal or the memory compressor holds a quarter of the memory; elsewhere it waits under memory pressure while another admitted run is still running. The Memory Guard (--guard) ends the newest admitted run while memory is critical, and that run exits ${EXIT_ADMISSION_BLOCKED} with the reason.

Exit codes:
  ${EXIT_ADMISSION_BLOCKED}   the Admission Deadline passed with the gate still closed; blocked, not a failure.
  ${EXIT_USAGE}    usage error, such as a missing command.
  otherwise the command's code, or 128 plus the signal number.

Environment:
${[
  [`${MEMORY_GATE_ENV}=off`, "skip the gate"],
  [MEMORY_GATE_ADMITTED_ENV, "set on the command; a gate nested in it skips"],
  [
    DESKTOP_WAIT_ENV,
    `the Admission Deadline (default ${ADMISSION_DEADLINE_MS / 60_000} min)`,
  ],
  [DESKTOP_DIR_ENV, `the state directory (now ${desktopStateDir()})`],
]
  .map(([name, meaning]) => `  ${name!.padEnd(30)}${meaning}`)
  .join("\n")}`;

function usage(message: string): never {
  console.error(`memory-gate: ${message}`);
  process.exit(EXIT_USAGE);
}

const argv = await yargs(hideBin(process.argv))
  .scriptName("memory-gate")
  .usage(
    "node packages/scripts/scripts/memory-gate.ts -- <command> [args...]\nnode packages/scripts/scripts/memory-gate.ts --probe\nnode packages/scripts/scripts/memory-gate.ts --guard",
  )
  .option("probe", {
    type: "boolean",
    describe: `print whether the gate admits a run now, with the memory numbers and the largest holders; exit 0 when open, ${EXIT_ADMISSION_BLOCKED} when closed`,
  })
  .option("guard", {
    type: "boolean",
    describe: `run the Memory Guard (macOS): every ${GUARD_POLL_MS / 1000} s, at critical memory, end the newest admitted run`,
  })
  .parserConfiguration({ "populate--": true })
  .epilogue(epilogue)
  .strict()
  .version(false)
  .wrap(null)
  .fail((message, error) => {
    if (error != null) throw error;
    usage(message);
  })
  .parseAsync();
const now = () => Temporal.Now.instant();

if (argv.probe) {
  const memory =
    process.platform === "darwin"
      ? await Effect.runPromise(readMacosMemory())
      : undefined;
  const verdict = memory
    ? macosVerdict(memory)
    : await Effect.runPromise(memoryVerdict());
  const numbers = memory ? ` ${describeMacosMemory(memory)}.` : "";
  const holders = memory
    ? ` Largest: ${largestHolders(execFileSync("top", ["-l", "1", "-o", "mem", "-n", "20", "-stats", "command,mem"], { encoding: "utf8" }))}.`
    : "";
  console.log(
    `Memory Gate: ${verdict ? `closed: ${verdict}` : "open"}.${numbers}${holders}`,
  );
  process.exit(verdict ? EXIT_ADMISSION_BLOCKED : 0);
}

if (argv.guard) {
  if (process.platform !== "darwin") usage("--guard runs on macOS only");
  const dir = desktopStateDir();
  console.log(`${now().toString()} Memory Guard: watching ${dir}`);
  for (;;) {
    const memory = await Effect.runPromise(readMacosMemory());
    const nowMs = now().epochMilliseconds;
    for (const pid of finishEndedRuns(dir, nowMs))
      console.log(
        `${now().toString()} Memory Guard: killed pid ${pid}, which still ran after SIGTERM`,
      );
    const critical = macosCritical(memory);
    const run = critical ? runToEnd(dir, nowMs) : undefined;
    if (critical && run) {
      const pids = processTree(
        execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }),
        run.pid,
      );
      endRun(dir, run.pid, {
        reason: `${critical} (${describeMacosMemory(memory)})`,
        atMs: nowMs,
        pids,
      });
      console.log(
        `${now().toString()} Memory Guard: ended pid ${run.pid}: ${critical}`,
      );
    }
    await sleep(GUARD_POLL_MS);
  }
}

const [command, ...args] = ((argv["--"] as unknown[] | undefined) ?? []).map(
  String,
);
if (!command)
  usage(
    "name the command after: -- <command> [args...], or give --probe or --guard",
  );

const admitted = await admitMemoryRun();
const options = {
  stdio: "inherit",
  env: admitted
    ? { ...process.env, [MEMORY_GATE_ADMITTED_ENV]: "1" }
    : process.env,
} as const;
const child =
  process.platform === "win32"
    ? spawn([command, ...args].join(" "), { ...options, shell: true })
    : spawn(command, args, options);
for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => child.kill(signal));
}
process.on("SIGINT", () => {});
child.on("error", (error) => {
  console.error(error.message);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  const ended = guardMessage(desktopStateDir(), process.pid);
  if (ended) {
    console.error(ended);
    process.exit(EXIT_ADMISSION_BLOCKED);
  }
  process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0));
});
