import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type {
  AdmittedRun,
  HostProcess,
  MemoryConfig,
  ProcessTable,
} from "./memory-host.ts";
import {
  admittedRuns,
  describeMacosMemory,
  desktopStateDir,
  emulatorRecords,
  EXIT_ADMISSION_BLOCKED,
  formatMemoryConfig,
  initMemoryConfig,
  memoryConfigPath,
  MEMORY_RUNNING,
  PRESSURE_LEVELS,
  processStartMs,
  readMacosMemorySync,
  readMemoryConfig,
  readProcessTable,
  removeEmulator,
  RERUN_ADVICE,
} from "./memory-host.ts";

const MEMORY_ENDED = "memory-ended";
export const MEMORY_GUARD_ENDS = "memory-guard-ends.jsonl";
const NOTE_KEEP_MS = 60_000;
const SAME_START_MS = 2_000;
const RECORD_START_MS = 3_000;

interface EndedProcess {
  readonly pid: number;
  readonly startMs: number;
}

interface Ended {
  readonly reason: string;
  readonly atMs: number;
  readonly processes: readonly EndedProcess[];
}

export interface GuardEnd {
  readonly time: string;
  readonly kind: "run" | "stray-emulator";
  readonly pid: number;
  readonly avd?: string;
  readonly ageSeconds: number;
  readonly reason: string;
}

const noteDir = (dir: string) => join(dir, MEMORY_ENDED);

function notes(dir: string): string[] {
  try {
    return readdirSync(noteDir(dir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function endedNote(dir: string, pid: number): Ended | undefined {
  try {
    return JSON.parse(
      readFileSync(join(noteDir(dir), String(pid)), "utf8"),
    ) as Ended;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function writeNote(dir: string, pid: number, ended: Ended) {
  mkdirSync(noteDir(dir), { recursive: true });
  writeFileSync(join(noteDir(dir), String(pid)), JSON.stringify(ended));
}

export interface GuardTick {
  readonly dir: string;
  readonly table: ProcessTable;
  readonly nowMs: number;
}

const sameStart = (a: number, b: number, toleranceMs: number) =>
  Math.abs(a - b) <= toleranceMs;

/** The newest admitted run that the guard has not ended, when the guard ended no run in the last spacingMs. */
export function runToEnd(
  { dir, nowMs }: Omit<GuardTick, "table">,
  runs: readonly AdmittedRun[],
  spacingMs: number,
): AdmittedRun | undefined {
  const recent = notes(dir).some((name) => {
    const note = endedNote(dir, Number(name));
    return note !== undefined && nowMs - note.atMs < spacingMs;
  });
  if (recent) return undefined;
  return runs.find((run) => !endedNote(dir, run.pid));
}

export function processTree(table: ProcessTable, root: number): HostProcess[] {
  const children = Map.groupBy(table.values(), (each) => each.ppid);
  const top = table.get(root);
  const tree = top ? [top] : [];
  for (const each of tree) tree.push(...(children.get(each.pid) ?? []));
  return tree;
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

const ageSeconds = (startMs: number, nowMs: number) =>
  Math.max(0, Math.round((nowMs - startMs) / 1000));

/** Sends SIGTERM to the run and each of its descendants, and removes its marker. */
export function endRun(
  { dir, table, nowMs }: GuardTick,
  run: AdmittedRun,
  reason: string,
): GuardEnd {
  const tree = processTree(table, run.pid);
  writeNote(dir, run.pid, {
    reason,
    atMs: nowMs,
    processes: tree.map(({ pid, startMs }) => ({ pid, startMs })),
  });
  rmSync(join(dir, MEMORY_RUNNING, String(run.pid)), { force: true });
  for (const each of tree) signal(each.pid, "SIGTERM");
  return journal(dir, {
    time: Temporal.Instant.fromEpochMilliseconds(nowMs).toString(),
    kind: "run",
    pid: run.pid,
    ageSeconds: ageSeconds(tree[0]?.startMs ?? run.markedMs, nowMs),
    reason,
  });
}

/** Once killAfterMs has passed since its SIGTERM, sends SIGKILL to each process of an ended run that still runs with the same start, then forgets them. Removes old notes. */
export function finishEndedRuns(
  { dir, table, nowMs }: GuardTick,
  killAfterMs: number,
  keepMs: number,
): number[] {
  const killed: number[] = [];
  for (const name of notes(dir)) {
    const note = endedNote(dir, Number(name));
    if (!note) continue;
    if (note.processes.length === 0) {
      if (nowMs - note.atMs > Math.max(NOTE_KEEP_MS, keepMs))
        rmSync(join(noteDir(dir), name), { force: true });
      continue;
    }
    if (nowMs - note.atMs < killAfterMs) continue;
    for (const each of note.processes) {
      const now = table.get(each.pid);
      if (!now || !sameStart(now.startMs, each.startMs, SAME_START_MS))
        continue;
      signal(each.pid, "SIGKILL");
      killed.push(each.pid);
    }
    writeNote(dir, Number(name), { ...note, processes: [] });
  }
  return killed;
}

export function guardMessage(dir: string, pid: number): string | undefined {
  const note = endedNote(dir, pid);
  if (!note) return undefined;
  const at = Temporal.Instant.fromEpochMilliseconds(note.atMs)
    .toZonedDateTimeISO(Temporal.Now.timeZoneId())
    .toPlainTime()
    .toString({ smallestUnit: "second" });
  return `Memory Guard: ended this run at ${at}: ${note.reason}. ${RERUN_ADVICE} Report this as ended by the Memory Guard, not as a test failure. Exit ${EXIT_ADMISSION_BLOCKED}.`;
}

export interface StrayEmulator {
  readonly process: HostProcess;
  readonly avd: string;
}

/** The AVD of a qemu-system process of a ZotLit AVD, named as "-avd ZotLit…" or "@ZotLit…". */
export function zotlitAvd(command: string): string | undefined {
  const [program = "", ...args] = command.split(/\s+/);
  if (!basename(program).startsWith("qemu-system-")) return undefined;
  const named = args.findIndex((arg) => arg === "-avd");
  const avd =
    named >= 0
      ? args[named + 1]
      : args.find((arg) => arg.startsWith("@ZotLit"))?.slice(1);
  return avd?.startsWith("ZotLit") ? avd : undefined;
}

/** Removes each emulator record whose qemu process does not run with the recorded start. */
export function pruneEmulatorRecords(dir: string, table: ProcessTable) {
  for (const [pid, record] of emulatorRecords(dir)) {
    const qemu = table.get(pid);
    if (!qemu || !sameStart(qemu.startMs, record.startedMs, RECORD_START_MS))
      removeEmulator(dir, pid);
  }
}

/** Each ZotLit emulator at least graceMs old that no record ties to a live admitted run. */
export function strayEmulators(
  { dir, table, nowMs }: GuardTick,
  runs: readonly AdmittedRun[],
  graceMs: number,
): StrayEmulator[] {
  const records = emulatorRecords(dir);
  const holders = new Set(runs.map((run) => run.pid));
  const strays: StrayEmulator[] = [];
  for (const each of table.values()) {
    const avd = zotlitAvd(each.command);
    if (!avd || nowMs - each.startMs < graceMs) continue;
    const record = records.get(each.pid);
    const held =
      record !== undefined &&
      holders.has(record.holder) &&
      sameStart(record.startedMs, each.startMs, RECORD_START_MS);
    if (!held) strays.push({ process: each, avd });
  }
  return strays;
}

/** Sends SIGTERM to a stray emulator only when the process of that pid still has the start that the table gave. */
export function endStrayEmulator(
  { dir, nowMs }: Omit<GuardTick, "table">,
  stray: StrayEmulator,
  graceSeconds: number,
): GuardEnd | undefined {
  const startMs = processStartMs(stray.process.pid, nowMs);
  if (
    startMs === undefined ||
    !sameStart(startMs, stray.process.startMs, SAME_START_MS)
  )
    return undefined;
  signal(stray.process.pid, "SIGTERM");
  removeEmulator(dir, stray.process.pid);
  return journal(dir, {
    time: Temporal.Instant.fromEpochMilliseconds(nowMs).toString(),
    kind: "stray-emulator",
    pid: stray.process.pid,
    avd: stray.avd,
    ageSeconds: ageSeconds(stray.process.startMs, nowMs),
    reason: `a ZotLit emulator that no live admitted run holds, older than ${graceSeconds} s`,
  });
}

function journal(dir: string, end: GuardEnd): GuardEnd {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, MEMORY_GUARD_ENDS), `${JSON.stringify(end)}\n`);
  return end;
}

export function formatGuardEnd(end: GuardEnd): string {
  return `${end.time} ${end.kind} pid ${end.pid}${end.avd ? ` (${end.avd})` : ""}, age ${end.ageSeconds} s: ${end.reason}`;
}

/** The last entries of the journal of ends, oldest first. */
export function guardEnds(dir: string, count: number): GuardEnd[] {
  let text: string;
  try {
    text = readFileSync(join(dir, MEMORY_GUARD_ENDS), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(-count)
    .map((line) => JSON.parse(line) as GuardEnd);
}

const now = () => Temporal.Now.instant();
const log = (message: string) =>
  console.log(`${now().toString()} Memory Guard: ${message}`);

interface GuardState {
  criticalReadings: number;
  problems: string;
}

function guardStep(dir: string, config: MemoryConfig, state: GuardState) {
  const nowMs = now().epochMilliseconds;
  const memory = readMacosMemorySync();
  const tick: GuardTick = { dir, table: readProcessTable(nowMs), nowMs };
  for (const pid of finishEndedRuns(
    tick,
    config.guardKillAfterSeconds * 1000,
    config.guardSpacingSeconds * 1000,
  ))
    log(
      `sent SIGKILL to pid ${pid}, which still ran ${config.guardKillAfterSeconds} s after SIGTERM`,
    );
  if (memory.pressureLevel >= PRESSURE_LEVELS[config.guardLogPressureLevel])
    log(describeMacosMemory(memory));
  state.criticalReadings =
    memory.pressureLevel >= PRESSURE_LEVELS.critical
      ? state.criticalReadings + 1
      : 0;
  const report = (end: GuardEnd | undefined) => {
    if (end) log(`ended ${formatGuardEnd(end)}`);
  };
  if (
    config.guardEndsRuns &&
    state.criticalReadings >= config.guardCriticalSamples
  ) {
    const run = runToEnd(
      tick,
      admittedRuns(dir, tick.table),
      config.guardSpacingSeconds * 1000,
    );
    if (run)
      report(
        endRun(
          tick,
          run,
          `macOS memory pressure is critical on ${state.criticalReadings} readings in a row (${describeMacosMemory(memory)})`,
        ),
      );
  }
  pruneEmulatorRecords(dir, tick.table);
  if (config.endStrayEmulators) {
    const runs = admittedRuns(dir, tick.table);
    for (const stray of strayEmulators(
      tick,
      runs,
      config.strayEmulatorGraceSeconds * 1000,
    ))
      report(endStrayEmulator(tick, stray, config.strayEmulatorGraceSeconds));
  }
}

async function main(args: readonly string[]) {
  if (args.includes("--init-config")) {
    const path = memoryConfigPath();
    console.log(`${initMemoryConfig(path)} ${path}`);
    return;
  }
  if (process.platform !== "darwin") {
    console.error("memory-guard: the Memory Guard runs on macOS only.");
    process.exit(2);
  }
  const dir = desktopStateDir();
  if (args.includes("--check")) {
    const reading = readMemoryConfig();
    console.log(
      [
        `Memory Guard: ${describeMacosMemory(readMacosMemorySync())}.`,
        `State: ${dir}`,
        ...formatMemoryConfig(reading),
      ].join("\n"),
    );
    return;
  }
  log(`watching ${dir}`);
  const state: GuardState = { criticalReadings: 0, problems: "" };
  for (;;) {
    const reading = readMemoryConfig();
    const problems = reading.problems.join("\n");
    if (problems !== state.problems)
      for (const problem of reading.problems) log(`config problem: ${problem}`);
    state.problems = problems;
    guardStep(dir, reading.config, state);
    await sleep(reading.config.guardPollSeconds * 1000);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
