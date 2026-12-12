import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";

import {
  EXIT_ADMISSION_BLOCKED,
  isAlive,
  MEMORY_RUNNING,
} from "./memory-gate.ts";

const MEMORY_ENDED = "memory-ended";
export const GUARD_POLL_MS = 5_000;
export const GUARD_SPACING_MS = 15_000;
export const GUARD_KILL_AFTER_MS = 10_000;
const NOTE_KEEP_MS = 60_000;

const SPACES = regex("\\s+");

export interface AdmittedRun {
  readonly pid: number;
  readonly startedMs: number;
}

interface Ended {
  readonly reason: string;
  readonly atMs: number;
  readonly pids: readonly number[];
}

function entries(path: string): string[] {
  try {
    return readdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function admittedRuns(dir: string): AdmittedRun[] {
  const running = join(dir, MEMORY_RUNNING);
  return entries(running)
    .map((name) => ({ pid: Number(name), path: join(running, name) }))
    .filter(({ pid }) => Number.isInteger(pid) && isAlive(pid))
    .map(({ pid, path }) => ({
      pid,
      startedMs: statSync(path, { throwIfNoEntry: false })?.mtimeMs,
    }))
    .filter((run): run is AdmittedRun => run.startedMs !== undefined)
    .toSorted((a, b) => b.startedMs - a.startedMs);
}

function endedNote(dir: string, pid: number): Ended | undefined {
  try {
    return JSON.parse(
      readFileSync(join(dir, MEMORY_ENDED, String(pid)), "utf8"),
    ) as Ended;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The newest admitted run that the guard has not ended, when the guard ended no run in the last GUARD_SPACING_MS. */
export function runToEnd(dir: string, nowMs: number): AdmittedRun | undefined {
  const recent = entries(join(dir, MEMORY_ENDED)).some((name) => {
    const note = endedNote(dir, Number(name));
    return note !== undefined && nowMs - note.atMs < GUARD_SPACING_MS;
  });
  if (recent) return undefined;
  return admittedRuns(dir).find((run) => !endedNote(dir, run.pid));
}

/** The pid and each descendant of it, in the output of `ps -axo pid=,ppid=`. */
export function processTree(ps: string, root: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of ps.trim().split("\n")) {
    const [pid = Number.NaN, ppid = Number.NaN] = line
      .trim()
      .split(SPACES)
      .map(Number);
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const tree = [root];
  for (const pid of tree) tree.push(...(children.get(pid) ?? []));
  return tree;
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function endRun(dir: string, pid: number, ended: Ended) {
  mkdirSync(join(dir, MEMORY_ENDED), { recursive: true });
  writeFileSync(join(dir, MEMORY_ENDED, String(pid)), JSON.stringify(ended));
  for (const each of ended.pids) signal(each, "SIGTERM");
}

/** Sends SIGKILL to each process of an ended run that still runs GUARD_KILL_AFTER_MS after its SIGTERM, and removes old notes of runs that are gone. */
export function finishEndedRuns(dir: string, nowMs: number): number[] {
  const killed: number[] = [];
  for (const name of entries(join(dir, MEMORY_ENDED))) {
    const note = endedNote(dir, Number(name));
    if (!note) continue;
    const alive = note.pids.filter(isAlive);
    if (alive.length === 0 && nowMs - note.atMs > NOTE_KEEP_MS)
      rmSync(join(dir, MEMORY_ENDED, name), { force: true });
    if (nowMs - note.atMs < GUARD_KILL_AFTER_MS) continue;
    for (const pid of alive) signal(pid, "SIGKILL");
    killed.push(...alive);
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
  return `Memory Guard: ended this run at ${at}: ${note.reason}. Run it again when "node packages/scripts/scripts/memory-gate.ts --probe" in ZotLit Repo prints open. Report this as ended by the Memory Guard, not as a test failure. Exit ${EXIT_ADMISSION_BLOCKED}.`;
}
