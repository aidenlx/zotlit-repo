import { Clock, Config, Effect, Schema } from "effect";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";

import { guardMessage } from "./memory-guard.ts";
import type { MacosMemory, MemoryConfig } from "./memory-host.ts";
import {
  compressorPercent,
  DESKTOP_DIR_ENV,
  defaultDesktopStateDir,
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  gb,
  isAlive,
  MACOS_SYSCTL_ARGS,
  MEMORY_RUNNING,
  parseMacosMemory,
  PRESSURE_LEVELS,
  pressureName,
  readMemoryConfig,
  rerunAdvice,
} from "./memory-host.ts";

export {
  DESKTOP_DIR_ENV,
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  isAlive,
  MEMORY_RUNNING,
} from "./memory-host.ts";

export const MEMORY_GATE_ENV = "ZOTLIT_MEMORY_GATE";
export const MEMORY_GATE_ADMITTED_ENV = "ZOTLIT_MEMORY_GATE_ADMITTED";

export const DESKTOP_WAIT_ENV = "ZOTLIT_DESKTOP_WAIT";
export const ADMISSION_DEADLINE_MS = 9 * 60_000;

const STALE_LOCK_MS = 10_000;
/** How long a ticket that waits for CPU slots or for ownerSlots lets later-ranked runs that fit start before it. After this, it reserves its width, as queueVerdict says. */
export const BACKFILL_BOUND_MS = 2 * 60_000;
const LAST_START = "last-start";
const MEMORY_QUEUE = "memory-queue";
const MEMORY_OWNERS = "memory-owners";
const MEMORY_ADMITTED = "memory-admitted.json";
const ADMITTED_KEPT = 256;
export const GATE_OWNER_ENV = "ZOTLIT_GATE_OWNER";

interface MemoryWaiter {
  token: string;
  pid: number;
  deadline: number;
  /** The CPU slots of the run. A ticket of an older gate has no width and keeps strict FIFO. */
  width?: number;
  /** When the ticket entered the queue. */
  queuedAt?: number;
  owner: string;
  path?: string;
}

type StoredTicket = Omit<MemoryWaiter, "owner"> & { owner?: string };

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, min: 60_000, h: 3_600_000 };
const DURATION = regex("^(?<count>\\d+(?:\\.\\d+)?)(?<unit>ms|s|min|m|h)$");

export function parseDuration(text: string): number {
  const match = DURATION.exec(text.trim());
  if (!match) {
    throw new Error(
      `"${text}" is not a duration; write it as 300ms, 90s, 20m, or 2h.`,
    );
  }
  const { count, unit } = match.groups;
  return Math.round(Number(count) * UNIT_MS[unit]);
}

export function admissionWaitMs(): number {
  const wait = process.env[DESKTOP_WAIT_ENV];
  return wait ? parseDuration(wait) : ADMISSION_DEADLINE_MS;
}

const UNIT_BYTES = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
const TOP_SIZE = regex("^(?<count>[\\d.]+)(?<unit>[BKMG])");
const SPACES = regex("\\s+");

export function macosVerdict(
  memory: MacosMemory,
  config: Pick<
    MemoryConfig,
    "gatePressureLevel" | "gateCompressorPercent" | "gateSwapUsedGb"
  >,
): string | undefined {
  if (memory.pressureLevel >= PRESSURE_LEVELS[config.gatePressureLevel])
    return `macOS memory pressure is ${pressureName(memory.pressureLevel)}`;
  const share = compressorPercent(memory);
  if (
    config.gateCompressorPercent !== null &&
    share >= config.gateCompressorPercent
  )
    return `the memory compressor holds ${share}% of memory, at or above ${config.gateCompressorPercent}%`;
  if (
    config.gateSwapUsedGb !== null &&
    memory.swapUsedBytes >= config.gateSwapUsedGb * 1024 ** 3
  )
    return `macOS uses ${gb(memory.swapUsedBytes)} of swap, at or above ${config.gateSwapUsedGb} GB`;
  return undefined;
}

/** The largest memory footprints in the output of `top -l 1 -o mem -stats command,mem`, summed by program name. */
export function largestHolders(top: string, count = 3): string {
  const lines = top.split("\n");
  const header = lines.findIndex((line) => line.trim().startsWith("COMMAND"));
  const sums = new Map<string, { bytes: number; processes: number }>();
  for (const line of lines.slice(header + 1)) {
    const words = line.trim().split(SPACES);
    const size = TOP_SIZE.exec(words.pop() ?? "")?.groups;
    const name = words.join(" ");
    if (!size || !name) continue;
    const sum = sums.get(name) ?? { bytes: 0, processes: 0 };
    sums.set(name, {
      bytes: sum.bytes + Number(size.count) * UNIT_BYTES[size.unit],
      processes: sum.processes + 1,
    });
  }
  return [...sums]
    .toSorted(([, a], [, b]) => b.bytes - a.bytes)
    .slice(0, count)
    .map(
      ([name, { bytes, processes }]) =>
        `${name}${processes > 1 ? ` x${processes}` : ""} ${(bytes / 1024 ** 3).toFixed(1)} GB`,
    )
    .join(", ");
}

function commitVerdict(committed: number, physical: number, max: number) {
  const ratio = committed / physical;
  return ratio <= max
    ? undefined
    : `memory committed at ${ratio.toFixed(2)}x physical, above ${max}x`;
}

const WindowsMemory = Schema.fromJsonString(
  Schema.Struct({
    TotalVisibleMemorySize: Schema.Finite,
    TotalVirtualMemorySize: Schema.Finite,
    FreeVirtualMemory: Schema.Finite,
  }),
);

type LimitConfig = Pick<
  MemoryConfig,
  "maxCommitRatio" | "maxCgroupUsagePercent"
>;

export function windowsVerdict(
  os: {
    TotalVisibleMemorySize: number;
    TotalVirtualMemorySize: number;
    FreeVirtualMemory: number;
  },
  config: LimitConfig,
): string | undefined {
  return commitVerdict(
    os.TotalVirtualMemorySize - os.FreeVirtualMemory,
    os.TotalVisibleMemorySize,
    config.maxCommitRatio,
  );
}

export function linuxVerdict(
  meminfo: string,
  config: LimitConfig,
): string | undefined {
  const sizes = new Map(
    meminfo.split("\n").map((line) => {
      const [name = "", size = ""] = line.split(":");
      return [name, Number.parseInt(size.trim(), 10)] as const;
    }),
  );
  const kib = (name: string) => {
    const size = sizes.get(name);
    return size === undefined || Number.isNaN(size) ? 0 : size;
  };
  const total = kib("MemTotal");
  return commitVerdict(
    total - kib("MemAvailable") + kib("SwapTotal") - kib("SwapFree"),
    total,
    config.maxCommitRatio,
  );
}

export function linuxCgroupVerdict(
  limitText: string,
  usageText: string,
  config: LimitConfig,
): { reason?: string } | undefined {
  const limit = Number(limitText.trim());
  if (!Number.isFinite(limit) || limit <= 0) return undefined;
  const ratio = Number(usageText.trim()) / limit;
  return ratio > config.maxCgroupUsagePercent / 100
    ? {
        reason: `cgroup memory use is ${Math.round(ratio * 100)}% of its limit`,
      }
    : {};
}

function readCgroupMemory(file: string): string {
  try {
    return readFileSync(join("/sys/fs/cgroup", file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

class MemoryGateIoError extends Schema.TaggedError<
  MemoryGateIoError,
  { readonly brand: unique symbol }
>()("MemoryGateIoError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

function io<A>(operation: string, body: () => A) {
  return Effect.try({
    try: body,
    catch: (cause) => MemoryGateIoError.make({ operation, cause }),
  });
}

function run(command: string, args: string[], env?: NodeJS.ProcessEnv) {
  return Effect.callback<string, MemoryGateIoError>((resume, signal) => {
    execFile(
      command,
      args,
      { encoding: "utf8", signal, ...(env ? { env } : {}) },
      (cause, stdout) => {
        resume(
          cause
            ? Effect.fail(MemoryGateIoError.make({ operation: command, cause }))
            : Effect.succeed(stdout),
        );
      },
    );
  });
}

export const readMacosMemory = Effect.fnUntraced(function* () {
  const sysctl = yield* run("sysctl", MACOS_SYSCTL_ARGS);
  const vmStat = yield* run("vm_stat", []);
  return parseMacosMemory(sysctl, vmStat);
});

export const memoryVerdict = Effect.fnUntraced(function* (
  config: MemoryConfig,
) {
  if (process.platform === "darwin") {
    const memory = yield* readMacosMemory();
    return macosVerdict(memory, config);
  }
  if (process.platform === "win32") {
    const output = yield* run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,TotalVirtualMemorySize,FreeVirtualMemory | ConvertTo-Json",
    ]);
    const os = yield* Schema.decodeEffect(WindowsMemory)(output).pipe(
      Effect.mapError((cause) =>
        MemoryGateIoError.make({ operation: "read Windows memory", cause }),
      ),
    );
    return windowsVerdict(os, config);
  }
  return yield* io("read Linux memory", () => {
    const cgroup = linuxCgroupVerdict(
      readCgroupMemory("memory.max"),
      readCgroupMemory("memory.current"),
      config,
    );
    return cgroup
      ? cgroup.reason
      : linuxVerdict(readFileSync("/proc/meminfo", "utf8"), config);
  });
});

export interface OwnerProcess {
  readonly pid: number;
  readonly ppid: number;
  /** `ps` lstart in the C locale: the same in every reading, unlike a start derived from etime. */
  readonly started: string;
  readonly command: string;
}

const OWNER_PS_ARGS = ["-axo", "pid=,ppid=,lstart=,command="];
const OWNER_PS_LINE = regex(
  "^\\s*(?<pid>\\d+)\\s+(?<ppid>\\d+)\\s+\\w+\\s+(?<month>\\w+)\\s+(?<day>\\d+)\\s+(?<time>[\\d:]+)\\s+(?<year>\\d+)\\s+(?<command>.*)$",
);

export function parseOwnerTable(ps: string): Map<number, OwnerProcess> {
  const table = new Map<number, OwnerProcess>();
  for (const line of ps.split("\n")) {
    const match = OWNER_PS_LINE.exec(line)?.groups;
    if (!match) continue;
    const pid = Number(match.pid);
    table.set(pid, {
      pid,
      ppid: Number(match.ppid),
      started: `${match.year}-${match.month}-${match.day.padStart(2, "0")}T${match.time}`,
      command: match.command.trim(),
    });
  }
  return table;
}

const commandWords = (command: string) => command.trim().split(SPACES);
const programName = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** `claude daemon` and `claude bg-pty-host` serve many sessions, so neither owns a run. */
export function isClaudeSession(command: string): boolean {
  const [program = "", next = ""] = commandWords(command);
  return (
    programName(program) === "claude" &&
    next !== "daemon" &&
    next !== "bg-pty-host"
  );
}

export function sessionOwner(
  table: ReadonlyMap<number, OwnerProcess>,
  pid: number,
): string {
  const seen = new Set<number>();
  for (
    let at = table.get(pid)?.ppid;
    at !== undefined && at > 1 && !seen.has(at);
    at = table.get(at)?.ppid
  ) {
    seen.add(at);
    const parent = table.get(at);
    if (parent && isClaudeSession(parent.command))
      return `claude:${parent.pid}:${parent.started}`;
  }
  return `pid:${pid}`;
}

export function shortCommand(command: string): string {
  const [program = "", next, value] = commandWords(command);
  const words = [programName(program)];
  if (next !== undefined) words.push(programName(next));
  if (next?.startsWith("-") && value !== undefined && !value.startsWith("-"))
    words.push(programName(value).slice(0, 8));
  return words.join(" ");
}

const NAMED_OWNER = "named:";
const CLAUDE_OWNER = regex("^claude:(?<pid>\\d+):");
const PID_OWNER = regex("^pid:(?<pid>\\d+)$");

export function ownerPid(owner: string): number | undefined {
  const match = (CLAUDE_OWNER.exec(owner) ?? PID_OWNER.exec(owner))?.groups;
  return match ? Number(match.pid) : undefined;
}

export function ownerLabel(
  owner: string,
  commands: ReadonlyMap<number, string>,
  cwds: ReadonlyMap<number, string> = new Map(),
): string {
  if (owner.startsWith(NAMED_OWNER)) return owner.slice(NAMED_OWNER.length);
  const pid = ownerPid(owner);
  if (pid === undefined) return owner;
  const command = commands.get(pid);
  const cwd = cwds.get(pid);
  return `${command ? `${shortCommand(command)} ` : ""}pid ${pid}${cwd ? ` in ${cwd}` : ""}`;
}

export const readGateOwner = Effect.fnUntraced(function* (): Effect.fn.Return<
  { readonly owner: string; readonly warning?: string },
  Config.ConfigError
> {
  const named = yield* Config.String(GATE_OWNER_ENV).pipe(
    Config.withDefault(""),
  );
  if (named.trim()) return { owner: `${NAMED_OWNER}${named.trim()}` };
  const self = `pid:${process.pid}`;
  if (process.platform === "win32") return { owner: self };
  return yield* run("ps", OWNER_PS_ARGS, { ...process.env, LC_ALL: "C" }).pipe(
    Effect.map((ps) => ({
      owner: sessionOwner(parseOwnerTable(ps), process.pid),
    })),
    Effect.catchTag("MemoryGateIoError", (error) =>
      Effect.succeed({
        owner: self,
        warning: `ps did not list the processes (${String(error.cause)}), so this run is its own owner and does not share the order of its session`,
      }),
    ),
  );
});

export function lastGateStart(
  dir: string = desktopStateDir(),
): Temporal.Instant | undefined {
  try {
    return Temporal.Instant.from(
      readFileSync(join(dir, LAST_START), "utf8").trim(),
    );
  } catch {
    return undefined;
  }
}

let endsOnGuardNote = false;
let removesRecordsOnExit = false;
const recordsToRemove = new Set<string>();

/** Marks a SIGTERM listener that ends the run itself on a note of the Memory Guard, after it has stopped what the run holds. The gate's own listener then leaves the exit to it. */
export const ENDS_RUN_ON_GUARD_NOTE = Symbol.for(
  "zotlit.ends-run-on-guard-note",
);

/** Records an admitted run in memory-running/<pid>, with the CPU slots that it takes. */
export function recordAdmittedRun(
  dir: string,
  pid: number = process.pid,
  { width, owner }: { readonly width: number; readonly owner?: string } = {
    width: 1,
  },
) {
  const running = join(dir, MEMORY_RUNNING);
  mkdirSync(running, { recursive: true });
  const marker = join(running, String(pid));
  const ownerFile = join(dir, MEMORY_OWNERS, String(pid));
  if (owner) {
    mkdirSync(join(dir, MEMORY_OWNERS), { recursive: true });
    writeFileSync(ownerFile, owner);
  } else rmSync(ownerFile, { force: true });
  writeFileSync(marker, String(width));
  if (pid !== process.pid) return;
  recordsToRemove.add(marker).add(ownerFile);
  if (!removesRecordsOnExit) {
    removesRecordsOnExit = true;
    process.once("exit", () => {
      for (const path of recordsToRemove) rmSync(path, { force: true });
    });
  }
  if (endsOnGuardNote) return;
  endsOnGuardNote = true;
  process.on("SIGTERM", () => {
    if (
      process
        .listeners("SIGTERM")
        .some((listener) => ENDS_RUN_ON_GUARD_NOTE in listener)
    )
      return;
    const ended = guardMessage(dir, process.pid);
    if (ended) {
      console.error(ended);
      process.exit(EXIT_ADMISSION_BLOCKED);
    }
    if (process.listenerCount("SIGTERM") === 1)
      process.exit(128 + constants.signals.SIGTERM);
  });
}

/** The CPU slots in a marker. An empty or unreadable marker, as a run before CPU slots wrote, counts as 1. */
function markerWidth(path: string): number {
  try {
    const width = Number(readFileSync(path, "utf8"));
    return Number.isInteger(width) && width >= 1 ? width : 1;
  } catch {
    return 1;
  }
}

function markerOwner(dir: string, pid: number): string {
  try {
    return (
      readFileSync(join(dir, MEMORY_OWNERS, String(pid)), "utf8").trim() ||
      `pid:${pid}`
    );
  } catch {
    return `pid:${pid}`;
  }
}

export interface AdmittedSlots {
  readonly pid: number;
  readonly width: number;
  readonly owner: string;
}

export interface QueuedTicket {
  readonly token: string;
  readonly pid: number;
  readonly owner: string;
  readonly seq: number;
  readonly width?: number;
  readonly queuedAt?: number;
  /** Written without an owner, by an older gate, which admits in arrival order. */
  readonly arrivalOnly?: boolean;
}

export interface GateLoad {
  /** The live admitted runs other than this process. */
  readonly runs: readonly AdmittedSlots[];
  readonly tickets: readonly QueuedTicket[];
  /** The time of the last admission of each owner, in ms; an owner that is absent was not admitted lately. */
  readonly served?: ReadonlyMap<string, number>;
}

function readAdmitted(dir: string): Record<string, number> {
  try {
    return JSON.parse(
      readFileSync(join(dir, MEMORY_ADMITTED), "utf8"),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

/** Notes the time of an owner's admission; it keeps the ADMITTED_KEPT most recent owners. Call it under the start lock. */
function markAdmitted(dir: string, owner: string, at: number) {
  const kept = Object.entries({ ...readAdmitted(dir), [owner]: at })
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, ADMITTED_KEPT);
  const path = join(dir, MEMORY_ADMITTED);
  writeFileSync(`${path}.tmp`, JSON.stringify(Object.fromEntries(kept)));
  renameSync(`${path}.tmp`, path);
}

function otherAdmittedRuns(dir: string): AdmittedSlots[] {
  const running = join(dir, MEMORY_RUNNING);
  mkdirSync(running, { recursive: true });
  const runs: AdmittedSlots[] = [];
  for (const name of readdirSync(running, { encoding: "utf8" })) {
    const pid = Number(name);
    if (pid === process.pid) continue;
    const path = join(running, name);
    if (isAlive(pid))
      runs.push({
        pid,
        width: markerWidth(path),
        owner: markerOwner(dir, pid),
      });
    else {
      rmSync(path, { force: true });
      rmSync(join(dir, MEMORY_OWNERS, name), { force: true });
    }
  }
  return runs;
}

function queuedTickets(
  dir: string,
  now: number,
  keep: string | undefined,
): QueuedTicket[] {
  const queue = join(dir, MEMORY_QUEUE);
  mkdirSync(queue, { recursive: true });
  const tickets: QueuedTicket[] = [];
  for (const name of readdirSync(queue, { encoding: "utf8" })) {
    if (!name.endsWith(".json")) continue;
    const path = join(queue, name);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const ticket = JSON.parse(text) as StoredTicket;
    if (
      ticket.token !== keep &&
      (!isAlive(ticket.pid) || now >= ticket.deadline)
    ) {
      rmSync(path, { force: true });
      continue;
    }
    tickets.push({
      token: ticket.token,
      pid: ticket.pid,
      owner: ticket.owner ?? `pid:${ticket.pid}`,
      seq: Number(name.split("-")[0]),
      ...(ticket.owner === undefined ? { arrivalOnly: true } : {}),
      ...(typeof ticket.width === "number" ? { width: ticket.width } : {}),
      ...(typeof ticket.queuedAt === "number"
        ? { queuedAt: ticket.queuedAt }
        : {}),
    });
  }
  return tickets.toSorted((a, b) => a.seq - b.seq);
}

/** Removes the records of ended runs and the tickets past their deadline, except the ticket `keep`, and returns the rest. */
export function readAndPruneGateLoad(
  dir: string,
  now: number,
  keep?: string,
): GateLoad {
  return {
    runs: otherAdmittedRuns(dir),
    tickets: queuedTickets(dir, now, keep),
    served: new Map(Object.entries(readAdmitted(dir))),
  };
}

function enqueue(dir: string, waiter: MemoryWaiter, now: number) {
  const queue = join(dir, MEMORY_QUEUE);
  mkdirSync(queue, { recursive: true });
  const sequence = join(dir, `${MEMORY_QUEUE}.seq`);
  const stored = Number(
    readFileSync(sequence, { encoding: "utf8", flag: "a+" }),
  );
  const last = Number.isNaN(stored) ? 0 : stored;
  const seq = last + 1;
  writeFileSync(`${sequence}.tmp`, String(seq));
  renameSync(`${sequence}.tmp`, sequence);
  waiter.path = join(queue, `${seq}-${waiter.token}.json`);
  waiter.queuedAt = now;
  const draft = `${waiter.path}.tmp`;
  writeFileSync(draft, JSON.stringify(waiter));
  renameSync(draft, waiter.path);
}

export function ownerSlotsInUse(
  runs: readonly AdmittedSlots[],
): Map<string, number> {
  const slots = new Map<string, number>();
  for (const run of runs)
    slots.set(run.owner, (slots.get(run.owner) ?? 0) + run.width);
  return slots;
}

const thenBy = (first: number, second: number) =>
  first === 0 ? second : first;

const slotSum = (runs: readonly AdmittedSlots[]) =>
  runs.reduce((sum, run) => sum + run.width, 0);

function ownerCap(
  load: GateLoad,
  owner: string,
  ownerSlots: number | null,
): number | undefined {
  return ownerSlots !== null &&
    load.tickets.some((ticket) => ticket.owner !== owner)
    ? ownerSlots
    : undefined;
}

export function ownerVerdict(
  load: GateLoad,
  run: { readonly owner: string; readonly width?: number },
  ownerSlots: number | null,
): string | undefined {
  const cap = ownerCap(load, run.owner, ownerSlots);
  if (cap === undefined) return undefined;
  const used = ownerSlotsInUse(load.runs).get(run.owner) ?? 0;
  const width = run.width ?? 1;
  return used > 0 && used + width > cap
    ? `its owner has ${used} of ${cap} owner slots in use, this run needs ${width}, and a run of another owner waits`
    : undefined;
}

export interface GateRules {
  readonly now: number;
  readonly cpuSlots: number | null;
  readonly ownerSlots: number | null;
}

/** When the turn of each owner with a queued ticket started: the later of its last admission and the arrival of its first queued ticket. */
function ownerTurns(load: GateLoad): Map<string, number> {
  const turns = new Map<string, number>();
  for (const { owner, queuedAt = 0 } of load.tickets)
    turns.set(owner, Math.min(turns.get(owner) ?? queuedAt, queuedAt));
  for (const [owner, arrived] of turns)
    turns.set(owner, Math.max(arrived, load.served?.get(owner) ?? -1));
  return turns;
}

/** Compares two tickets in the fair order of queueVerdict: by the start of their owner's turn, then by the owner admitted least lately, then by arrival. */
export function fairOrder(
  load: GateLoad,
): (
  a: Pick<QueuedTicket, "owner" | "seq">,
  b: Pick<QueuedTicket, "owner" | "seq">,
) => number {
  const turns = ownerTurns(load);
  const turnOf = (owner: string) => turns.get(owner) ?? Number.MAX_SAFE_INTEGER;
  const servedOf = (owner: string) => load.served?.get(owner) ?? -1;
  return (a, b) =>
    thenBy(
      turnOf(a.owner) - turnOf(b.owner),
      thenBy(servedOf(a.owner) - servedOf(b.owner), a.seq - b.seq),
    );
}

/** The tickets in the order that the gate serves them. An older gate waits for each ticket that arrived before its own, so its ticket goes after each of them; else it and a later run of this gate could each wait for the other. */
export function servingOrder(load: GateLoad): QueuedTicket[] {
  const queue = load.tickets
    .filter((ticket) => !ticket.arrivalOnly)
    .toSorted(fairOrder(load));
  const older = load.tickets
    .filter((ticket) => ticket.arrivalOnly)
    .toSorted((a, b) => a.seq - b.seq);
  for (const ticket of older) {
    const after = queue.findLastIndex((each) => each.seq < ticket.seq);
    queue.splice(after + 1, 0, ticket);
  }
  return queue;
}

/**
 * Why a ticket waits for the tickets that go before it, or undefined when none holds it.
 *
 * Fair order (fairOrder): the turn of an owner starts at the later of its last admission and the arrival of its first queued ticket. The tickets rank by the start of their owner's turn, earliest first, then by the owner admitted least lately, then by arrival; so an owner whose run was just admitted goes after each owner that already waits, and the first queued run of an owner waits for at most one run of each other owner. A ticket waits for each ticket that ranks before it, with two exceptions for a ticket that waits for CPU slots (cpuSlots) or for the cap of its owner (ownerSlots), not for memory:
 * - Backfill: until BACKFILL_BOUND_MS after it entered the queue, a later-ranked run passes it.
 * - Reserve: after the bound, it reserves its width. A later-ranked run passes it only when the admitted slots, the widths that the passed tickets reserve and its own width fit in cpuSlots, and, for a run of the same owner while ownerSlots caps that owner, when the slots of the owner, the widths reserved by its passed tickets and its own width fit in ownerSlots.
 *
 * So once a ticket has waited the bound, a run of an owner whose turn started later starts before it only when it fits beside the reserved widths. A ticket of an older gate goes after each ticket that arrived before it (servingOrder), and one with no width is never passed.
 */
export function queueVerdict(
  load: GateLoad,
  waiter: QueuedTicket,
  { now, cpuSlots, ownerSlots }: GateRules,
): string | undefined {
  const used = ownerSlotsInUse(load.runs);
  const slotsOf = (owner: string) => used.get(owner) ?? 0;
  const inUse = slotSum(load.runs);
  const width = waiter.width ?? 1;
  const cap = ownerCap(load, waiter.owner, ownerSlots);
  let reserved = 0;
  let reservedByOwner = 0;
  const queue = servingOrder(load);
  const place = queue.findIndex((ticket) => ticket.token === waiter.token);
  const ahead = queue.slice(0, place);
  for (const ticket of ahead) {
    const behind = `behind pid ${ticket.pid}`;
    const { width: needs, queuedAt } = ticket;
    if (typeof needs !== "number" || typeof queuedAt !== "number")
      return `waiting ${behind} at the Memory Gate`;
    const holdsForSlots =
      (cpuSlots !== null && slotsVerdict(inUse, needs, cpuSlots)) ||
      ownerVerdict(load, ticket, ownerSlots);
    if (!holdsForSlots) return `waiting ${behind} at the Memory Gate`;
    if (now - queuedAt < BACKFILL_BOUND_MS) continue;
    reserved += needs;
    const sameOwner = ticket.owner === waiter.owner;
    if (sameOwner) reservedByOwner += needs;
    const fitsCpu = cpuSlots === null || inUse + reserved + width <= cpuSlots;
    const fitsOwner =
      !sameOwner ||
      cap === undefined ||
      slotsOf(waiter.owner) + reservedByOwner + width <= cap;
    if (!fitsCpu || !fitsOwner)
      return reserves(ticket.pid, now - queuedAt, needs);
  }
  return undefined;
}

const reserves = (pid: number, waitedMs: number, width: number) =>
  `behind pid ${pid}, which has waited ${Math.floor(waitedMs / 60_000)} min, so it reserves its ${width} CPU slots and only a run that fits beside them starts before it`;

function runningVerdict(dir: string): string | undefined {
  const running = otherAdmittedRuns(dir).length;
  if (running === 0) return undefined;
  return `${running === 1 ? "1 admitted run is" : `${running} admitted runs are`} still running`;
}

/** The CPU slots of the live admitted runs other than this process. */
export function cpuSlotsInUse(dir: string): number {
  return slotSum(otherAdmittedRuns(dir));
}

export function slotsVerdict(
  inUse: number,
  width: number,
  cpuSlots: number,
): string | undefined {
  return inUse > 0 && inUse + width > cpuSlots
    ? `${inUse} of ${cpuSlots} CPU slots in use, and this run needs ${width}`
    : undefined;
}

interface StartVerdict {
  wait?: string;
  warning?: string;
}

interface StartRule {
  readonly alone: boolean;
  readonly width: number;
  readonly config: MemoryConfig;
}

const tryStart = Effect.fnUntraced(function* (
  dir: string,
  waiter: MemoryWaiter,
  { alone, width, config }: StartRule,
) {
  const lock = join(dir, `${LAST_START}.lock`);
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.acquireUseRelease(
    io("claim start lock", () => {
      try {
        mkdirSync(lock);
        return true;
      } catch {
        const changed = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
        if (changed !== undefined && now - changed > STALE_LOCK_MS)
          rmSync(lock, { recursive: true, force: true });
        return false;
      }
    }),
    Effect.fnUntraced(function* (claimed): Effect.fn.Return<
      StartVerdict,
      MemoryGateIoError
    > {
      if (!claimed) return { wait: "another run is starting" };
      if (alone) {
        const running = yield* io("read admitted runs", () => {
          const verdict = runningVerdict(dir);
          // Without a ticket, the runs behind this one start while it waits.
          if (verdict && waiter.path) {
            rmSync(waiter.path, { force: true });
            delete waiter.path;
          }
          return verdict;
        });
        if (running) return { wait: `${running}, and this run measures alone` };
      }
      const load = yield* io("read memory queue", () => {
        if (!waiter.path) enqueue(dir, waiter, now);
        return readAndPruneGateLoad(dir, now, waiter.token);
      });
      const ticket = load.tickets.find((each) => each.token === waiter.token);
      if (!ticket) {
        delete waiter.path;
        return {
          wait: "another run removed this run's ticket, so it queues again",
        };
      }
      const { cpuSlots, ownerSlots } = config;
      const queued = queueVerdict(load, ticket, { now, cpuSlots, ownerSlots });
      if (queued) return { wait: queued };
      const slots =
        cpuSlots === null
          ? undefined
          : slotsVerdict(slotSum(load.runs), width, cpuSlots);
      if (slots) return { wait: slots };
      const owned = ownerVerdict(load, ticket, ownerSlots);
      if (owned) return { wait: owned };
      const pressure = yield* memoryVerdict(config);
      if (pressure) {
        const running = yield* io("read admitted runs", () =>
          runningVerdict(dir),
        );
        if (running) return { wait: `${pressure}, and ${running}` };
        if (process.platform === "darwin" && config.loneRunWaits)
          return { wait: pressure };
      }
      const started = yield* Clock.currentTimeMillis;
      yield* io("record admitted start", () => {
        writeFileSync(
          join(dir, LAST_START),
          Temporal.Instant.fromEpochMilliseconds(started).toString(),
        );
        markAdmitted(dir, waiter.owner, started);
        recordAdmittedRun(dir, process.pid, { width, owner: waiter.owner });
        rmSync(waiter.path!, { force: true });
      });
      return pressure
        ? {
            warning: `${pressure}, with no other admitted run to wait for; this run starts`,
          }
        : {};
    }),
    (claimed) =>
      Effect.sync(() => {
        if (claimed) rmSync(lock, { recursive: true, force: true });
      }),
  );
});

export class MemoryGateClosedError extends Error {
  readonly _tag = "MemoryGateClosedError";
  readonly reason: string;
  constructor(reason: string) {
    super(`Memory Gate: still closed at the Admission Deadline: ${reason}.`);
    this.reason = reason;
  }
}

export interface MemoryGateOptions {
  /** Start only while no other admitted run is running. Later runs still start beside this one. */
  alone?: boolean;
  /** The CPU slots that the run takes, such as its Vitest workers. The gate checks them only when the config sets cpuSlots. Default 1. */
  width?: number;
  dir?: string;
  deadline?: number;
  pollMs?: number;
  log?: (message: string) => void;
}

const GATE_OFF = `Memory Gate: off: this run starts without the wait; it is recorded, so the Memory Guard can end it.`;

const waitKind = (wait: string) =>
  wait
    .replaceAll(/\d+ admitted runs? (?:is|are)/g, "admitted runs")
    .replaceAll(/[\d.]+/g, "#");

const readGateOwnerLogged = Effect.fnUntraced(function* (
  log: (message: string) => void,
) {
  const { owner, warning } = yield* readGateOwner();
  if (warning) log(`Memory Gate: warning: ${warning}.`);
  return owner;
});

const passWithoutAdmission = Effect.fnUntraced(function* (
  dir: string,
  log: (message: string) => void,
) {
  const admitted = yield* Config.String(MEMORY_GATE_ADMITTED_ENV).pipe(
    Config.withDefault(""),
  );
  if (admitted) return "inside" as const;
  const gate = yield* Config.String(MEMORY_GATE_ENV).pipe(
    Config.withDefault(""),
  );
  if (gate !== "off") return undefined;
  log(GATE_OFF);
  const owner = yield* readGateOwnerLogged(log);
  yield* io("record the run", () =>
    recordAdmittedRun(dir, process.pid, { width: 1, owner }),
  ).pipe(
    Effect.catchTag("MemoryGateIoError", (error) =>
      Effect.sync(() =>
        log(
          `Memory Gate: warning: the run is not recorded, so the Memory Guard cannot see it: ${String(error.cause)}`,
        ),
      ),
    ),
  );
  return "off" as const;
});

function configReader(log: (message: string) => void) {
  let problems = "";
  return io("read the memory config", () => {
    const reading = readMemoryConfig();
    const found = reading.problems.join("; ");
    if (found && found !== problems) log(`Memory Gate: warning: ${found}.`);
    problems = found;
    return reading.config;
  });
}

export const passMemoryGate = Effect.fnUntraced(function* (
  options: MemoryGateOptions = {},
) {
  const configuredDir = yield* Config.String(DESKTOP_DIR_ENV).pipe(
    Config.withDefault(""),
  );
  const dir = options.dir ?? (configuredDir || defaultDesktopStateDir());
  const log = options.log ?? ((message: string) => console.error(message));
  if (yield* passWithoutAdmission(dir, log)) return false;
  const owner = yield* readGateOwnerLogged(log);
  const waitText = yield* Config.String(DESKTOP_WAIT_ENV).pipe(
    Config.withDefault(""),
  );
  const deadline =
    options.deadline ??
    (yield* Clock.currentTimeMillis) +
      (waitText ? parseDuration(waitText) : ADMISSION_DEADLINE_MS);
  return yield* Effect.acquireUseRelease(
    io("create memory waiter", () => {
      mkdirSync(dir, { recursive: true });
      const waiter: MemoryWaiter = {
        token: randomUUID(),
        pid: process.pid,
        deadline,
        width: options.width ?? 1,
        owner,
      };
      const leave = () => {
        if (waiter.path) rmSync(waiter.path, { force: true });
      };
      process.on("exit", leave);
      return { waiter, leave };
    }),
    Effect.fnUntraced(function* ({ waiter }) {
      let reported: string | undefined;
      let wait: string | undefined;
      const readConfig = configReader(log);
      for (;;) {
        if ((yield* Clock.currentTimeMillis) >= deadline)
          return yield* Effect.fail(
            new MemoryGateClosedError(wait ?? "Admission Deadline passed"),
          );
        const verdict = yield* tryStart(dir, waiter, {
          alone: options.alone ?? false,
          width: options.width ?? 1,
          config: yield* readConfig,
        });
        wait = verdict.wait;
        if (!wait) {
          if (verdict.warning) log(`Memory Gate: warning: ${verdict.warning}.`);
          return true;
        }
        const left = deadline - (yield* Clock.currentTimeMillis);
        const kind = waitKind(wait);
        if (reported === undefined)
          log(
            `Memory Gate: waiting: ${wait}. The Admission Deadline is in ${Math.ceil(left / 60_000)} min.`,
          );
        else if (kind !== reported) log(`Memory Gate: waiting: ${wait}`);
        reported = kind;
        yield* Effect.sleep(Math.min(options.pollMs ?? 100, Math.max(0, left)));
      }
    }),
    ({ leave }) =>
      Effect.sync(() => {
        leave();
        process.off("exit", leave);
      }),
  );
});

export type MemoryGateTry =
  | { readonly wait: string }
  | { readonly wait?: undefined; readonly ownAdmission: boolean };

/**
 * A ticket of the Memory Gate for a run that waits for something else too, such as a Desktop Slot, and so must not wait in the gate.
 * Each try is one admission attempt by the rules of passMemoryGate. The ticket keeps its place in the queue between tries.
 * leave() takes the ticket out of the queue and gives back the admission of the last try; a later try joins the back of the queue.
 */
export function memoryGateTicket(options: {
  dir: string;
  deadline: number;
  width?: number;
  log?: (message: string) => void;
}) {
  const { dir } = options;
  const width = options.width ?? 1;
  const log = options.log ?? ((message: string) => console.error(message));
  const readConfig = configReader(log);
  const waiter: MemoryWaiter = {
    token: randomUUID(),
    pid: process.pid,
    deadline: options.deadline,
    width,
    owner: `pid:${process.pid}`,
  };
  let ownerRead = false;
  let recorded = false;
  let listening = false;
  const dropTicket = () => {
    if (waiter.path) rmSync(waiter.path, { force: true });
  };
  const forget = () => {
    if (listening) process.off("exit", dropTicket);
    listening = false;
    delete waiter.path;
    delete waiter.queuedAt;
  };
  const tryOnce = Effect.fnUntraced(function* (): Effect.fn.Return<
    MemoryGateTry,
    MemoryGateIoError | Config.ConfigError
  > {
    const without = yield* passWithoutAdmission(dir, log);
    if (without) {
      recorded = without === "off";
      return { ownAdmission: false };
    }
    if (!ownerRead) {
      waiter.owner = yield* readGateOwnerLogged(log);
      ownerRead = true;
    }
    if (!listening) {
      yield* io("create memory waiter", () =>
        mkdirSync(dir, { recursive: true }),
      );
      process.on("exit", dropTicket);
      listening = true;
    }
    const verdict = yield* tryStart(dir, waiter, {
      alone: false,
      width,
      config: yield* readConfig,
    });
    if (verdict.wait) return { wait: verdict.wait };
    if (verdict.warning) log(`Memory Gate: warning: ${verdict.warning}.`);
    forget();
    recorded = true;
    return { ownAdmission: true };
  });
  return {
    tryOnce,
    leave: () => {
      dropTicket();
      forget();
      if (recorded) {
        rmSync(join(dir, MEMORY_RUNNING, String(process.pid)), { force: true });
        rmSync(join(dir, MEMORY_OWNERS, String(process.pid)), { force: true });
      }
      recorded = false;
    },
  };
}

export const passMemoryGateOrExit = (options: MemoryGateOptions = {}) =>
  passMemoryGate(options).pipe(
    Effect.catchTag("MemoryGateClosedError", (error) =>
      Effect.sync(() => {
        console.error(
          `${error.message}\nReport this as blocked by the Memory Gate, not as a test failure. ${rerunAdvice(options.width ?? 1)} Exit ${EXIT_ADMISSION_BLOCKED}.`,
        );
        process.exit(EXIT_ADMISSION_BLOCKED);
      }),
    ),
  );

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function formatOwnerLoad(
  load: GateLoad,
  label: (owner: string) => string,
): string[] {
  const order = fairOrder(load);
  const owners = new Map<
    string,
    {
      slots: number;
      runs: number;
      tickets: number;
      queued: number;
      first: number;
    }
  >();
  const of = (owner: string) => {
    let entry = owners.get(owner);
    if (!entry) {
      entry = {
        slots: 0,
        runs: 0,
        tickets: 0,
        queued: 0,
        first: Number.MAX_SAFE_INTEGER,
      };
      owners.set(owner, entry);
    }
    return entry;
  };
  for (const run of load.runs) {
    const entry = of(run.owner);
    entry.slots += run.width;
    entry.runs += 1;
  }
  for (const ticket of load.tickets) {
    const entry = of(ticket.owner);
    entry.tickets += 1;
    entry.queued += ticket.width ?? 1;
    entry.first = Math.min(entry.first, ticket.seq);
  }
  if (owners.size === 0) return ["Owners: none admitted or queued."];
  return [
    "Owners, in the order the gate serves them:",
    ...[...owners]
      .toSorted(([ownerA, a], [ownerB, b]) =>
        order({ owner: ownerA, seq: a.first }, { owner: ownerB, seq: b.first }),
      )
      .map(
        ([owner, entry]) =>
          `  ${label(owner)}: ${count(entry.slots, "CPU slot")} admitted in ${count(entry.runs, "run")}; ${count(entry.tickets, "ticket")} queued for ${count(entry.queued, "CPU slot")}`,
      ),
  ];
}
