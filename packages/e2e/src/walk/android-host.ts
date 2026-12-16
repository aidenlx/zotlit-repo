import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { regex } from "@zotlit/config/regex";
import { EXIT_ADMISSION_BLOCKED } from "@zotlit/scripts/desktop-slot";

import {
  androidWalkSocket,
  EXIT_SESSION_GONE,
  requestSocket,
  SocketGoneError,
  WALK_SOCKET_ENV,
} from "./socket.ts";
import { WALK_ENV } from "./walk-mode.ts";

export interface AndroidStarted {
  launcher: number;
  launcherStart?: string;
  groups: number[];
  vault: string;
  socket: string;
}

export interface AndroidStartInfo {
  launcher: number;
  launcherStart?: string;
  groups: number[];
  socket: string;
}

export const ANDROID_SESSION_ENDED =
  "The Android walk session ended: its Emulator Slot Lease ended or the run stopped. Run mise run walk start --android again.";

export class AndroidWalkBlockedError extends Error {
  readonly exitCode = EXIT_ADMISSION_BLOCKED;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const PS_ROW = regex(
  "^\\s*(?<pid>\\d+)\\s+(?<ppid>\\d+)\\s+(?<pgid>\\d+)\\s*(?<command>.*)$",
);

interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  command: string;
}

function processTable(): ProcessRow[] {
  try {
    return execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,command="], {
      encoding: "utf8",
      maxBuffer: 1 << 24,
    })
      .split("\n")
      .flatMap((line) => {
        const match = PS_ROW.exec(line)?.groups;
        if (!match) return [];
        return [
          {
            pid: Number(match.pid),
            ppid: Number(match.ppid),
            pgid: Number(match.pgid),
            command: match.command ?? "",
          },
        ];
      });
  } catch {
    return [];
  }
}

function ownPgid(): number | undefined {
  try {
    return Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], {
        encoding: "utf8",
      }).trim(),
    );
  } catch {
    return undefined;
  }
}

export function processStart(pid: number): string | undefined {
  try {
    const start = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    }).trim();
    return start === "" ? undefined : start;
  } catch {
    return undefined;
  }
}

export function isRecordedLauncher(
  launcher: number,
  launcherStart?: string,
): boolean {
  if (!alive(launcher)) return false;
  if (launcherStart === undefined) return true;
  return processStart(launcher) === launcherStart;
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function groupIsOurs(table: readonly ProcessRow[], pgid: number): boolean {
  return table
    .filter((row) => row.pgid === pgid)
    .some((row) => row.command.includes("src/mobile/walk.mobile.ts"));
}

function descendantGroups(
  table: readonly ProcessRow[],
  launcher: number,
): number[] {
  const pids = new Set<number>([launcher]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of table)
      if (pids.has(row.ppid) && !pids.has(row.pid)) {
        pids.add(row.pid);
        grew = true;
      }
  }
  const own = ownPgid();
  return [
    ...new Set(
      table
        .filter((row) => pids.has(row.pid) && row.pgid !== own)
        .map((row) => row.pgid),
    ),
  ].toSorted((a, b) => a - b);
}

export function androidSessionGroups(
  current: {
    launcher: number;
    launcherStart?: string;
    groups?: number[];
  },
  root?: string,
): number[] {
  const table = processTable();
  const groups = new Set<number>();
  if (isRecordedLauncher(current.launcher, current.launcherStart))
    for (const group of descendantGroups(table, current.launcher))
      groups.add(group);
  for (const group of current.groups ?? [])
    if (groupAlive(group) && groupIsOurs(table, group)) groups.add(group);
  if (root !== undefined)
    for (const row of table)
      if (
        row.command.includes("src/mobile/walk.mobile.ts") &&
        row.command.includes(root) &&
        groupAlive(row.pgid)
      )
        groups.add(row.pgid);
  return [...groups].toSorted((a, b) => a - b);
}

export function androidSessionRunning(
  current: {
    launcher: number;
    launcherStart?: string;
    groups?: number[];
  },
  root?: string,
): boolean {
  return (
    isRecordedLauncher(current.launcher, current.launcherStart) ||
    androidSessionGroups(current, root).length > 0
  );
}

export async function endAndroidSession(
  current: {
    launcher: number;
    launcherStart?: string;
    groups?: number[];
  },
  root?: string,
): Promise<"ended" | "gone"> {
  const groups = androidSessionGroups(current, root);
  if (groups.length === 0) return "gone";
  for (const group of groups) {
    try {
      process.kill(-group, "SIGTERM");
    } catch {
      // The group is already gone.
    }
  }
  for (let waited = 0; waited < 300; waited++) {
    if (!groups.some(groupAlive)) return "ended";
    await delay(100);
  }
  for (const group of groups) {
    if (!groupAlive(group)) continue;
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // The group is already gone.
    }
  }
  for (let waited = 0; waited < 50; waited++) {
    if (!groups.some(groupAlive)) return "ended";
    await delay(100);
  }
  return "ended";
}

export function androidRequestEnded(result: {
  status: number | null;
  stderr: string | null;
}): boolean {
  return result.status === EXIT_SESSION_GONE;
}

export async function startAndroidWalk({
  root,
  results,
  log,
  logFile,
  signal,
  onStarted,
  onGroups,
}: {
  root: string;
  results: string;
  log: number;
  logFile: string;
  signal?: AbortSignal;
  onStarted?: (info: AndroidStartInfo) => void;
  onGroups?: (groups: number[]) => void;
}): Promise<AndroidStarted> {
  const socket = androidWalkSocket(`${results}:${process.pid}:${randomUUID()}`);
  const launcher = spawn(
    "pnpm",
    ["--filter", "@zotlit/e2e", "mobile", "src/mobile/walk.mobile.ts"],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        [WALK_ENV]: "1",
        ZOTLIT_E2E_RESULTS: results,
        [WALK_SOCKET_ENV]: socket,
      },
    },
  );
  let exited = false;
  let exitCode: number | null = null;
  let spawnError: Error | undefined;
  launcher.on("error", (error) => {
    spawnError = error;
    exited = true;
  });
  launcher.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });
  launcher.unref();
  const pid = launcher.pid;
  if (pid === undefined)
    throw new Error(`The Android walk did not start: ${String(spawnError)}`);
  const launcherStart = processStart(pid);
  let groups = androidSessionGroups({ launcher: pid, launcherStart }, root);
  onStarted?.({ launcher: pid, launcherStart, groups, socket });
  console.log(
    `Starting the Android emulator; the log is ${join(results, "launcher.log")}`,
  );
  for (;;) {
    if (signal?.aborted) {
      await endAndroidSession({ launcher: pid, launcherStart, groups }, root);
      throw new Error("The Android walk start was interrupted.");
    }
    if (!exited) {
      const nextGroups = androidSessionGroups(
        { launcher: pid, launcherStart, groups },
        root,
      );
      if (nextGroups.join(",") !== groups.join(",")) {
        groups = nextGroups;
        onGroups?.(groups);
      }
      try {
        const reply = await requestSocket(socket, { verb: "ping" }, 2_000);
        if (reply.ok) {
          groups = androidSessionGroups(
            { launcher: pid, launcherStart, groups },
            root,
          );
          return {
            launcher: pid,
            launcherStart,
            groups,
            vault: reply.text.replace(/^walk session of vault /, ""),
            socket,
          };
        }
      } catch {
        // The session socket is not listening yet.
      }
    }
    if (exited) {
      const text = readFileSync(logFile, "utf8").trimEnd();
      const tail = text.split("\n").slice(-8).join("\n");
      if (exitCode === 75 || /Exit 75|blocked by the Emulator Slot/.test(text))
        throw new AndroidWalkBlockedError(
          `Report this as blocked by the Emulator Slot: the Android walk got no emulator.\n${tail}`,
        );
      throw new Error(
        `The Android walk ended before it opened:\n${tail || String(spawnError)}`,
      );
    }
    await delay(250);
  }
}

export interface AndroidStopTarget {
  launcher: number;
  launcherStart?: string;
  groups?: number[];
  socket: string;
  state?: "starting" | "ready";
}

export async function stopAndroidWalk(
  current: AndroidStopTarget,
  root?: string,
): Promise<"stopped" | "ended"> {
  const { launcher, launcherStart, socket, state = "ready" } = current;
  if (state === "starting") {
    const result = await endAndroidSession(current, root);
    if (result === "ended") {
      console.log("Stopped the starting Android walk.");
      return "stopped";
    }
    process.stderr.write(`${ANDROID_SESSION_ENDED}\n`);
    return "ended";
  }
  if (!isRecordedLauncher(launcher, launcherStart)) {
    if (androidSessionRunning(current, root)) {
      await endAndroidSession(current, root);
      console.log(
        "Stopped the process group of the Android walk whose launcher had ended.",
      );
      return "stopped";
    }
    process.stderr.write(`${ANDROID_SESSION_ENDED}\n`);
    return "ended";
  }
  let outcome: "stopped" | "ended" = "stopped";
  try {
    const reply = await requestSocket(socket, { verb: "stop" }, 300_000);
    if (reply.ok) process.stdout.write(`${reply.text}\n`);
    else process.stderr.write(`${reply.error}\n`);
    if (reply.ok && reply.file) console.log(`file: ${reply.file}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !isRecordedLauncher(launcher, launcherStart) ||
      error instanceof SocketGoneError
    ) {
      if (androidSessionRunning(current, root)) {
        await endAndroidSession(current, root);
        return "stopped";
      }
      process.stderr.write(`${ANDROID_SESSION_ENDED}\n`);
      outcome = "ended";
    } else {
      process.stderr.write(
        `The walk session did not answer stop: ${message}\n`,
      );
    }
  }
  for (let waited = 0; waited < 3_000; waited++) {
    if (!androidSessionRunning(current, root)) break;
    await delay(100);
  }
  if (androidSessionRunning(current, root))
    await endAndroidSession(current, root);
  return outcome;
}
