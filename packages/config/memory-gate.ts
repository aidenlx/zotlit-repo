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
/** How long a run at the head of the queue lets later runs that fit in the free CPU slots start before it. After this, each later run waits until it starts. */
export const BACKFILL_BOUND_MS = 2 * 60_000;
const LAST_START = "last-start";
const MEMORY_QUEUE = "memory-queue";

interface MemoryWaiter {
  token: string;
  pid: number;
  deadline: number;
  /** The CPU slots of the run. A ticket of an older gate has no width and keeps strict FIFO. */
  width?: number;
  /** When the ticket entered the queue. */
  queuedAt?: number;
  path?: string;
}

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

function run(command: string, args: string[]) {
  return Effect.callback<string, MemoryGateIoError>((resume, signal) => {
    execFile(command, args, { encoding: "utf8", signal }, (cause, stdout) => {
      resume(
        cause
          ? Effect.fail(MemoryGateIoError.make({ operation: command, cause }))
          : Effect.succeed(stdout),
      );
    });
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

/** Marks a SIGTERM listener that ends the run itself on a note of the Memory Guard, after it has stopped what the run holds. The gate's own listener then leaves the exit to it. */
export const ENDS_RUN_ON_GUARD_NOTE = Symbol.for(
  "zotlit.ends-run-on-guard-note",
);

/** Records an admitted run in memory-running/<pid>, with the CPU slots that it takes. */
export function recordAdmittedRun(
  dir: string,
  pid: number = process.pid,
  width = 1,
) {
  const running = join(dir, MEMORY_RUNNING);
  mkdirSync(running, { recursive: true });
  const marker = join(running, String(pid));
  writeFileSync(marker, String(width));
  if (pid !== process.pid) return;
  process.once("exit", () => rmSync(marker, { force: true }));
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

function otherAdmittedWidths(dir: string): number[] {
  const running = join(dir, MEMORY_RUNNING);
  mkdirSync(running, { recursive: true });
  const widths: number[] = [];
  for (const name of readdirSync(running, { encoding: "utf8" })) {
    const pid = Number(name);
    if (pid === process.pid) continue;
    const path = join(running, name);
    if (isAlive(pid)) widths.push(markerWidth(path));
    else rmSync(path, { force: true });
  }
  return widths;
}

interface QueueCheck {
  readonly now: number;
  readonly cpuSlots: number | null;
}

/** A later run passes a ticket only while the ticket waits for CPU slots and is still in its bound. */
function passVerdict(
  ticket: MemoryWaiter,
  { now, cpuSlots }: QueueCheck,
  inUse: () => number,
): string | undefined {
  const behind = `behind pid ${ticket.pid}`;
  const { width, queuedAt } = ticket;
  if (
    cpuSlots === null ||
    typeof width !== "number" ||
    typeof queuedAt !== "number"
  )
    return `waiting ${behind} at the Memory Gate`;
  if (now - queuedAt >= BACKFILL_BOUND_MS)
    return `${behind}, which has waited ${Math.floor((now - queuedAt) / 60_000)} min, so no later run starts before it`;
  return slotsVerdict(inUse(), width, cpuSlots)
    ? undefined
    : `waiting ${behind} at the Memory Gate`;
}

function queueVerdict(dir: string, waiter: MemoryWaiter, check: QueueCheck) {
  const { now } = check;
  const queue = join(dir, MEMORY_QUEUE);
  mkdirSync(queue, { recursive: true });
  if (!waiter.path) {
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
  let slotsInUse: number | undefined;
  const inUse = () => (slotsInUse ??= cpuSlotsInUse(dir));
  const tickets = readdirSync(queue)
    .filter((name) => name.endsWith(".json"))
    .toSorted((a, b) => Number(a.split("-")[0]) - Number(b.split("-")[0]));
  for (const name of tickets) {
    const path = join(queue, name);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const ticket = JSON.parse(text) as MemoryWaiter;
    if (ticket.token === waiter.token) break;
    if (!isAlive(ticket.pid) || now >= ticket.deadline) {
      rmSync(path, { force: true });
      continue;
    }
    const wait = passVerdict(ticket, check, inUse);
    if (wait) return wait;
  }
  return undefined;
}

function runningVerdict(dir: string): string | undefined {
  const running = otherAdmittedWidths(dir).length;
  if (running === 0) return undefined;
  return `${running === 1 ? "1 admitted run is" : `${running} admitted runs are`} still running`;
}

/** The CPU slots of the live admitted runs other than this process. */
export function cpuSlotsInUse(dir: string): number {
  return otherAdmittedWidths(dir).reduce((sum, each) => sum + each, 0);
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
      const queued = yield* io("read memory queue", () =>
        queueVerdict(dir, waiter, { now, cpuSlots: config.cpuSlots }),
      );
      if (queued) return { wait: queued };
      const { cpuSlots } = config;
      if (cpuSlots !== null) {
        const slots = yield* io("read CPU slots", () =>
          slotsVerdict(cpuSlotsInUse(dir), width, cpuSlots),
        );
        if (slots) return { wait: slots };
      }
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
        recordAdmittedRun(dir, process.pid, width);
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

/** Passes a run with no wait and no admission of its own: inside a run that the gate admitted ("inside"), or with the gate off ("off"), where it records the run for the Memory Guard. */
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
  yield* io("record the run", () => recordAdmittedRun(dir)).pipe(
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

/** Reads the memory config, and logs its problems when they change. */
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

/** One try at the Memory Gate: why it waits, or whether the run took an admission of its own, which its children inherit. */
export type MemoryGateTry =
  | { readonly wait: string }
  | { readonly wait?: undefined; readonly admitted: boolean };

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
  };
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
      return { admitted: false };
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
    return { admitted: true };
  });
  return {
    tryOnce,
    leave: () => {
      dropTicket();
      forget();
      if (recorded)
        rmSync(join(dir, MEMORY_RUNNING, String(process.pid)), { force: true });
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
