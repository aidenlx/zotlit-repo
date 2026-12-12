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
import { tmpdir } from "node:os";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";

export const DESKTOP_DIR_ENV = "ZOTLIT_DESKTOP_DIR";
export const MEMORY_GATE_ENV = "ZOTLIT_MEMORY_GATE";
export const MEMORY_GATE_ADMITTED_ENV = "ZOTLIT_MEMORY_GATE_ADMITTED";

export const DESKTOP_WAIT_ENV = "ZOTLIT_DESKTOP_WAIT";
export const EXIT_ADMISSION_BLOCKED = 75;
export const ADMISSION_DEADLINE_MS = 9 * 60_000;

const MAX_COMMIT = 1.25;
const CLOSED_COMPRESSOR_SHARE = 0.25;
const CRITICAL_COMPRESSOR_SHARE = 0.33;
const CRITICAL_SWAP_FREE_BYTES = 256 * 1024 ** 2;
const MAX_CGROUP_USAGE = 0.9;
const STALE_LOCK_MS = 10_000;
const LAST_START = "last-start";
const MEMORY_QUEUE = "memory-queue";
export const MEMORY_RUNNING = "memory-running";

interface MemoryWaiter {
  token: string;
  pid: number;
  deadline: number;
  path?: string;
}

export function desktopStateDir(): string {
  const override = process.env[DESKTOP_DIR_ENV];
  if (override) return override;
  return defaultDesktopStateDir();
}

function defaultDesktopStateDir(): string {
  return process.platform === "win32"
    ? join(tmpdir(), "zotlit-desktop")
    : `/tmp/zotlit-desktop-${process.getuid?.()}`;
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

export interface MacosMemory {
  readonly pressureLevel: number;
  readonly physicalBytes: number;
  readonly compressorBytes: number;
  readonly swapFreeBytes: number;
}

const SWAP_FREE = regex("free = (?<size>[\\d.]+)(?<unit>[KMG])");
const COMPRESSOR_PAGES = regex(
  "Pages occupied by compressor:\\s+(?<pages>\\d+)",
);
const PAGE_SIZE = regex("page size of (?<bytes>\\d+) bytes");
const UNIT_BYTES = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
const TOP_SIZE = regex("^(?<count>[\\d.]+)(?<unit>[BKMG])");
const SPACES = regex("\\s+");

/** Reads the output of `sysctl -n kern.memorystatus_vm_pressure_level hw.memsize vm.swapusage` and of `vm_stat`. */
export function parseMacosMemory(sysctl: string, vmStat: string): MacosMemory {
  const [level = "", memsize = "", swap = ""] = sysctl.trim().split("\n");
  const free = SWAP_FREE.exec(swap)?.groups;
  const pages = Number(COMPRESSOR_PAGES.exec(vmStat)?.groups.pages ?? 0);
  const pageBytes = Number(PAGE_SIZE.exec(vmStat)?.groups.bytes ?? 16_384);
  return {
    pressureLevel: Number(level),
    physicalBytes: Number(memsize),
    compressorBytes: pages * pageBytes,
    swapFreeBytes: free ? Number(free.size) * UNIT_BYTES[free.unit] : Infinity,
  };
}

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const percent = (share: number) => `${Math.round(share * 100)}%`;

function compressorReason(memory: MacosMemory, limit: number) {
  const share = memory.compressorBytes / memory.physicalBytes;
  return share >= limit
    ? `the memory compressor holds ${percent(share)} of memory, at or above ${percent(limit)}`
    : undefined;
}

const PRESSURE_NAMES: Partial<Record<number, string>> = {
  1: "normal",
  2: "warning",
  4: "critical",
};
const pressureName = (level: number) =>
  PRESSURE_NAMES[level] ?? `level ${level}`;

export function describeMacosMemory(memory: MacosMemory): string {
  const pressure = pressureName(memory.pressureLevel);
  const swap = Number.isFinite(memory.swapFreeBytes)
    ? `, ${gb(memory.swapFreeBytes)} of swap free`
    : "";
  return `macOS memory pressure ${pressure}, compressor ${gb(memory.compressorBytes)} (${percent(memory.compressorBytes / memory.physicalBytes)} of ${gb(memory.physicalBytes)})${swap}`;
}

export function macosVerdict(memory: MacosMemory): string | undefined {
  if (memory.pressureLevel !== 1)
    return `macOS memory pressure is ${pressureName(memory.pressureLevel)}`;
  return compressorReason(memory, CLOSED_COMPRESSOR_SHARE);
}

export function macosCritical(memory: MacosMemory): string | undefined {
  if (memory.pressureLevel === 4) return "macOS memory pressure is critical";
  if (memory.swapFreeBytes < CRITICAL_SWAP_FREE_BYTES)
    return `only ${Math.round(memory.swapFreeBytes / 1024 ** 2)} MB of swap is free, below ${CRITICAL_SWAP_FREE_BYTES / 1024 ** 2} MB`;
  return compressorReason(memory, CRITICAL_COMPRESSOR_SHARE);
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

function commitVerdict(committed: number, physical: number) {
  const ratio = committed / physical;
  return ratio <= MAX_COMMIT
    ? undefined
    : `memory committed at ${ratio.toFixed(2)}x physical, above ${MAX_COMMIT}x`;
}

const WindowsMemory = Schema.fromJsonString(
  Schema.Struct({
    TotalVisibleMemorySize: Schema.Finite,
    TotalVirtualMemorySize: Schema.Finite,
    FreeVirtualMemory: Schema.Finite,
  }),
);

export function windowsVerdict(os: {
  TotalVisibleMemorySize: number;
  TotalVirtualMemorySize: number;
  FreeVirtualMemory: number;
}): string | undefined {
  return commitVerdict(
    os.TotalVirtualMemorySize - os.FreeVirtualMemory,
    os.TotalVisibleMemorySize,
  );
}

export function linuxVerdict(meminfo: string): string | undefined {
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
  );
}

export function linuxCgroupVerdict(
  limitText: string,
  usageText: string,
): { reason?: string } | undefined {
  const limit = Number(limitText.trim());
  if (!Number.isFinite(limit) || limit <= 0) return undefined;
  const ratio = Number(usageText.trim()) / limit;
  return ratio > MAX_CGROUP_USAGE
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
  const sysctl = yield* run("sysctl", [
    "-n",
    "kern.memorystatus_vm_pressure_level",
    "hw.memsize",
    "vm.swapusage",
  ]);
  const vmStat = yield* run("vm_stat", []);
  return parseMacosMemory(sysctl, vmStat);
});

export const memoryVerdict = Effect.fnUntraced(function* () {
  if (process.platform === "darwin") {
    const memory = yield* readMacosMemory();
    return macosVerdict(memory);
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
    return windowsVerdict(os);
  }
  return yield* io("read Linux memory", () => {
    const cgroup = linuxCgroupVerdict(
      readCgroupMemory("memory.max"),
      readCgroupMemory("memory.current"),
    );
    return cgroup
      ? cgroup.reason
      : linuxVerdict(readFileSync("/proc/meminfo", "utf8"));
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

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function recordAdmittedRun(dir: string, pid: number = process.pid) {
  const running = join(dir, MEMORY_RUNNING);
  mkdirSync(running, { recursive: true });
  const marker = join(running, String(pid));
  writeFileSync(marker, "");
  if (pid === process.pid)
    process.once("exit", () => rmSync(marker, { force: true }));
}

function otherAdmittedRuns(dir: string): number {
  const running = join(dir, MEMORY_RUNNING);
  let count = 0;
  for (const name of readdirSync(running, { encoding: "utf8" })) {
    const pid = Number(name);
    if (pid === process.pid) continue;
    if (isAlive(pid)) count++;
    else rmSync(join(running, name), { force: true });
  }
  return count;
}

function queueVerdict(dir: string, waiter: MemoryWaiter, now: number) {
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
    const draft = `${waiter.path}.tmp`;
    writeFileSync(draft, JSON.stringify(waiter));
    renameSync(draft, waiter.path);
  }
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
    return `waiting behind pid ${ticket.pid} at the Memory Gate`;
  }
  return undefined;
}

function runningVerdict(dir: string): string | undefined {
  mkdirSync(join(dir, MEMORY_RUNNING), { recursive: true });
  const running = otherAdmittedRuns(dir);
  if (running === 0) return undefined;
  return `${running === 1 ? "1 admitted run is" : `${running} admitted runs are`} still running`;
}

interface StartVerdict {
  wait?: string;
  warning?: string;
}

const tryStart = Effect.fnUntraced(function* (
  dir: string,
  waiter: MemoryWaiter,
  alone: boolean,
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
        queueVerdict(dir, waiter, now),
      );
      if (queued) return { wait: queued };
      const pressure = yield* memoryVerdict();
      if (pressure) {
        const running = yield* io("read admitted runs", () =>
          runningVerdict(dir),
        );
        if (running) return { wait: `${pressure}, and ${running}` };
        if (process.platform === "darwin") return { wait: pressure };
      }
      const started = yield* Clock.currentTimeMillis;
      yield* io("record admitted start", () => {
        writeFileSync(
          join(dir, LAST_START),
          Temporal.Instant.fromEpochMilliseconds(started).toString(),
        );
        recordAdmittedRun(dir);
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
  dir?: string;
  deadline?: number;
  pollMs?: number;
  log?: (message: string) => void;
}

export const passMemoryGate = Effect.fnUntraced(function* (
  options: MemoryGateOptions = {},
) {
  const gate = yield* Config.String(MEMORY_GATE_ENV).pipe(
    Config.withDefault(""),
  );
  if (gate === "off") return false;
  const admitted = yield* Config.String(MEMORY_GATE_ADMITTED_ENV).pipe(
    Config.withDefault(""),
  );
  if (admitted) return false;
  const configuredDir = yield* Config.String(DESKTOP_DIR_ENV).pipe(
    Config.withDefault(""),
  );
  const dir = options.dir ?? (configuredDir || defaultDesktopStateDir());
  const log = options.log ?? ((message: string) => console.error(message));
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
      };
      return waiter;
    }),
    Effect.fnUntraced(function* (waiter) {
      let reported: string | undefined;
      let wait: string | undefined;
      for (;;) {
        if ((yield* Clock.currentTimeMillis) >= deadline)
          return yield* Effect.fail(
            new MemoryGateClosedError(wait ?? "Admission Deadline passed"),
          );
        const verdict = yield* tryStart(dir, waiter, options.alone ?? false);
        wait = verdict.wait;
        if (!wait) {
          if (verdict.warning) log(`Memory Gate: warning: ${verdict.warning}.`);
          return true;
        }
        const kind = wait.replace(/[\d.]+x physical|\d+ admitted runs?/, "");
        if (kind !== reported) log(`Memory Gate: waiting: ${wait}`);
        reported = kind;
        const left = deadline - (yield* Clock.currentTimeMillis);
        yield* Effect.sleep(Math.min(options.pollMs ?? 100, Math.max(0, left)));
      }
    }),
    (waiter) =>
      Effect.sync(() => {
        if (waiter.path) rmSync(waiter.path, { force: true });
      }),
  );
});

export const passMemoryGateOrExit = (options: MemoryGateOptions = {}) =>
  passMemoryGate(options).pipe(
    Effect.catchTag("MemoryGateClosedError", (error) =>
      Effect.sync(() => {
        console.error(
          `${error.message}\nReport this as blocked by the Memory Gate, not as a test failure. Exit ${EXIT_ADMISSION_BLOCKED}.`,
        );
        process.exit(EXIT_ADMISSION_BLOCKED);
      }),
    ),
  );
