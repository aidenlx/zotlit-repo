#!/usr/bin/env node

import { Effect } from "effect";
import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:os";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  ADMISSION_DEADLINE_MS,
  DESKTOP_DIR_ENV,
  DESKTOP_WAIT_ENV,
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  largestHolders,
  cpuSlotsInUse,
  macosVerdict,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  memoryVerdict,
  readMacosMemory,
  slotsVerdict,
} from "@zotlit/config/memory-gate";
import { formatGuardEnd, guardEnds } from "@zotlit/config/memory-guard";
import {
  admittedRuns,
  describeMacosMemory,
  formatMemoryConfig,
  MEMORY_CONFIG_DEFAULTS,
  MEMORY_CONFIG_ENV,
  MEMORY_SETTINGS,
  memoryConfigPath,
  readMemoryConfig,
  readProcessTable,
} from "@zotlit/config/memory-host";

import { admitMemoryRun } from "#memory-admission";

const EXIT_USAGE = 2;

const columns = (rows: readonly (readonly [string, string])[]) =>
  rows.map(([name, meaning]) => `  ${name.padEnd(30)}${meaning}`).join("\n");

const epilogue = `The Memory Gate admits a heavy run in arrival order while the OS reports memory to spare. By default, on macOS a run waits while the kernel memory pressure level is warning or critical and another admitted run is still running; with none running it starts with a warning. On Linux and Windows the same holds for committed memory above ${MEMORY_CONFIG_DEFAULTS.maxCommitRatio}x physical memory. With cpuSlots set, a run also waits while the CPU slots of the admitted runs and its own --width would be more than cpuSlots; a run wider than cpuSlots waits until no other admitted run runs. The Memory Guard (node packages/config/memory-guard.ts) logs each reading under pressure, ends stray ZotLit emulators, and ends admitted runs only when guardEndsRuns is on; a run that it ends prints why and exits ${EXIT_ADMISSION_BLOCKED}.

Exit codes:
  ${EXIT_ADMISSION_BLOCKED}   the Admission Deadline passed with the gate still closed; blocked, not a failure.
  ${EXIT_USAGE}    usage error, such as a missing command.
  otherwise the command's code, or 128 plus the signal number.

Environment:
${columns([
  [
    `${MEMORY_GATE_ENV}=off`,
    "start without the wait; the run is still recorded",
  ],
  [MEMORY_GATE_ADMITTED_ENV, "set on the command; a gate nested in it skips"],
  [
    DESKTOP_WAIT_ENV,
    `the Admission Deadline (default ${ADMISSION_DEADLINE_MS / 60_000} min)`,
  ],
  [DESKTOP_DIR_ENV, `the state directory (now ${desktopStateDir()})`],
  [MEMORY_CONFIG_ENV, `the config file (now ${memoryConfigPath()})`],
])}

Config file: a JSON object; a key that is absent keeps its default:
${columns(
  Object.entries(MEMORY_SETTINGS).map(([key, setting]) => [
    key,
    `${setting.meaning} (default ${JSON.stringify(MEMORY_CONFIG_DEFAULTS[key as keyof typeof MEMORY_CONFIG_DEFAULTS])})`,
  ]),
)}`;

function usage(message: string): never {
  console.error(`memory-gate: ${message}`);
  process.exit(EXIT_USAGE);
}

const argv = await yargs(hideBin(process.argv))
  .scriptName("memory-gate")
  .usage(
    "node packages/scripts/scripts/memory-gate.ts -- <command> [args...]\nnode packages/scripts/scripts/memory-gate.ts --probe",
  )
  .option("width", {
    type: "number",
    default: 4,
    describe:
      "the CPU slots that the command takes, such as its Vitest workers, or with --probe, that the run to start takes; the gate checks them only when the config sets cpuSlots",
  })
  .option("probe", {
    type: "boolean",
    describe: `print whether the gate admits a run of --width CPU slots now, with the memory numbers, the CPU slots in use, the largest holders, the config, the admitted runs and the last ends of the Memory Guard; exit 0 when open, ${EXIT_ADMISSION_BLOCKED} when closed`,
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

function largest(): string | undefined {
  try {
    return largestHolders(
      execFileSync(
        "top",
        ["-l", "1", "-o", "mem", "-n", "20", "-stats", "command,mem"],
        { encoding: "utf8" },
      ),
    );
  } catch {
    return undefined;
  }
}

if (!Number.isInteger(argv.width) || argv.width < 1)
  usage(`--width takes a whole number of 1 or more; it got ${argv.width}.`);

if (argv.probe) {
  const reading = readMemoryConfig();
  const dir = desktopStateDir();
  const memory =
    process.platform === "darwin"
      ? await Effect.runPromise(readMacosMemory())
      : undefined;
  const pressure = memory
    ? macosVerdict(memory, reading.config)
    : await Effect.runPromise(memoryVerdict(reading.config));
  const { cpuSlots } = reading.config;
  const inUse = cpuSlots === null ? 0 : cpuSlotsInUse(dir);
  const slots =
    cpuSlots === null ? undefined : slotsVerdict(inUse, argv.width, cpuSlots);
  const verdict = [pressure, slots].filter(Boolean).join("; ");
  const holders = memory ? largest() : undefined;
  const table =
    process.platform === "win32"
      ? undefined
      : readProcessTable(Temporal.Now.instant().epochMilliseconds);
  const ends = guardEnds(dir, 3);
  console.log(
    [
      `Memory Gate: ${verdict ? `closed: ${verdict}` : "open"}.`,
      ...(memory ? [`${describeMacosMemory(memory)}.`] : []),
      ...(holders ? [`Largest: ${holders}.`] : []),
      `Admitted runs running: ${admittedRuns(dir, table).length}.`,
      ...(cpuSlots === null
        ? []
        : [`CPU slots in use: ${inUse} of ${cpuSlots}.`]),
      ...formatMemoryConfig(reading),
      ends.length > 0
        ? "Memory Guard ends, newest last:"
        : "Memory Guard ends: none.",
      ...ends.map((end) => `  ${formatGuardEnd(end)}`),
    ].join("\n"),
  );
  process.exit(verdict ? EXIT_ADMISSION_BLOCKED : 0);
}

const [command, ...args] = ((argv["--"] as unknown[] | undefined) ?? []).map(
  String,
);
if (!command)
  usage("name the command after: -- <command> [args...], or give --probe");

const admitted = await admitMemoryRun({ width: argv.width });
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
  process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0));
});
