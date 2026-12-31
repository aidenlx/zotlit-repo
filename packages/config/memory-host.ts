// The setup of ZotLit Home copies this file and memory-guard.ts out of the repository and runs them there, so both import only node: modules and each other.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const DESKTOP_DIR_ENV = "ZOTLIT_DESKTOP_DIR";
export const MEMORY_CONFIG_ENV = "ZOTLIT_MEMORY_CONFIG";
export const EXIT_ADMISSION_BLOCKED = 75;
export const MEMORY_RUNNING = "memory-running";
export const MEMORY_EMULATORS = "memory-emulators";
/** The advice after a run is blocked or ended. The probe checks the CPU slots for the width of the run. */
export const rerunAdvice = (width: number | string) =>
  `Do not start the run again at once: do other work, and start it again when "node packages/scripts/scripts/memory-gate.ts --probe --width ${width}" in ZotLit Repo prints open.`;

export function desktopStateDir(): string {
  return process.env[DESKTOP_DIR_ENV] || defaultDesktopStateDir();
}

export function defaultDesktopStateDir(): string {
  return process.platform === "win32"
    ? join(tmpdir(), "zotlit-desktop")
    : `/tmp/zotlit-desktop-${process.getuid?.()}`;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function entries(path: string): string[] {
  try {
    return readdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export const PRESSURE_LEVELS = { normal: 1, warning: 2, critical: 4 } as const;
type RaisedPressure = "warning" | "critical";

export function pressureName(level: number): string {
  const name = Object.entries(PRESSURE_LEVELS).find(
    ([, value]) => value === level,
  )?.[0];
  return name ?? `level ${level}`;
}

export interface MemoryConfig {
  readonly gatePressureLevel: RaisedPressure;
  readonly gateCompressorPercent: number | null;
  readonly gateSwapUsedGb: number | null;
  readonly loneRunWaits: boolean;
  readonly cpuSlots: number | null;
  readonly ownerSlots: number | null;
  readonly maxCommitRatio: number;
  readonly maxCgroupUsagePercent: number;
  readonly guardLogPressureLevel: RaisedPressure;
  readonly guardEndsRuns: boolean;
  readonly guardCriticalSamples: number;
  readonly guardPollSeconds: number;
  readonly guardSpacingSeconds: number;
  readonly guardKillAfterSeconds: number;
  readonly endStrayEmulators: boolean;
  readonly strayEmulatorGraceSeconds: number;
}

type MemoryConfigKey = keyof MemoryConfig;

export const MEMORY_CONFIG_DEFAULTS: MemoryConfig = {
  gatePressureLevel: "warning",
  gateCompressorPercent: null,
  gateSwapUsedGb: null,
  loneRunWaits: false,
  cpuSlots: null,
  ownerSlots: null,
  maxCommitRatio: 1.25,
  maxCgroupUsagePercent: 90,
  guardLogPressureLevel: "warning",
  guardEndsRuns: false,
  guardCriticalSamples: 2,
  guardPollSeconds: 5,
  guardSpacingSeconds: 15,
  guardKillAfterSeconds: 10,
  endStrayEmulators: true,
  strayEmulatorGraceSeconds: 60,
};

interface Setting {
  readonly expected: string;
  readonly accepts: (value: unknown) => boolean;
  readonly meaning: string;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const pressure = {
  expected: '"warning" or "critical"',
  accepts: (value: unknown) => value === "warning" || value === "critical",
};
const flag = {
  expected: "true or false",
  accepts: (value: unknown) => typeof value === "boolean",
};
const percent = {
  expected: "a number from 0 to 100",
  accepts: (value: unknown) => isNumber(value) && value >= 0 && value <= 100,
};
const positive = {
  expected: "a number above 0",
  accepts: (value: unknown) => isNumber(value) && value > 0,
};
const seconds = {
  expected: "a number of 0 or more",
  accepts: (value: unknown) => isNumber(value) && value >= 0,
};

export const MEMORY_SETTINGS: { readonly [K in MemoryConfigKey]: Setting } = {
  gatePressureLevel: {
    ...pressure,
    meaning:
      "on macOS, a new run waits while the kernel pressure level is at or above it",
  },
  gateCompressorPercent: {
    expected: "null or a number from 0 to 100",
    accepts: (value) => value === null || percent.accepts(value),
    meaning:
      "a number: on macOS, a new run also waits while the compressor holds at least this percent of physical memory",
  },
  gateSwapUsedGb: {
    expected: "null or a number above 0",
    accepts: (value) => value === null || positive.accepts(value),
    meaning:
      "a number: on macOS, a new run also waits while macOS uses at least this many GB of swap",
  },
  loneRunWaits: {
    ...flag,
    meaning:
      "true: on macOS, a run waits under pressure also when no other admitted run runs",
  },
  cpuSlots: {
    expected: "null or a whole number of 1 or more",
    accepts: (value) =>
      value === null || (Number.isInteger(value) && (value as number) >= 1),
    meaning:
      "a number: a new run waits while the CPU slots of the admitted runs and its own would be more than this; a wider run waits until no other admitted run runs",
  },
  ownerSlots: {
    expected: "null or a whole number of 1 or more",
    accepts: (value) =>
      value === null || (Number.isInteger(value) && (value as number) >= 1),
    meaning:
      "a number: while a run of another owner (a Claude Code session, or ZOTLIT_GATE_OWNER) waits, a new run waits while the CPU slots of its owner's admitted runs and its own would be more than this; a wider run waits until its owner has no admitted run",
  },
  maxCommitRatio: {
    ...positive,
    meaning:
      "on Linux and Windows, a run waits while committed memory is above this ratio of physical memory",
  },
  maxCgroupUsagePercent: {
    ...percent,
    meaning:
      "in a Linux cgroup with a limit, a run waits while its use is above this percent of the limit",
  },
  guardLogPressureLevel: {
    ...pressure,
    meaning: "the Memory Guard logs each reading at or above this level",
  },
  guardEndsRuns: {
    ...flag,
    meaning:
      "true: at critical pressure on guardCriticalSamples readings in a row, the Memory Guard ends the newest admitted run",
  },
  guardCriticalSamples: {
    expected: "a whole number of 1 or more",
    accepts: (value) => Number.isInteger(value) && (value as number) >= 1,
    meaning: "critical readings in a row before the Memory Guard ends a run",
  },
  guardPollSeconds: {
    ...positive,
    meaning: "seconds between two readings of the Memory Guard",
  },
  guardSpacingSeconds: {
    ...seconds,
    meaning:
      "seconds after the Memory Guard ends a run before it ends the next",
  },
  guardKillAfterSeconds: {
    ...seconds,
    meaning:
      "seconds after SIGTERM before the Memory Guard sends SIGKILL to each process of an ended run that still runs",
  },
  endStrayEmulators: {
    ...flag,
    meaning:
      "the Memory Guard sends SIGTERM to a ZotLit Android emulator that no live holder has recorded",
  },
  strayEmulatorGraceSeconds: {
    ...seconds,
    meaning: "the age in seconds before a stray emulator gets SIGTERM",
  },
};

const MEMORY_CONFIG_KEYS = Object.keys(MEMORY_SETTINGS) as MemoryConfigKey[];

export interface MemoryConfigReading {
  readonly path: string;
  readonly found: boolean;
  readonly config: MemoryConfig;
  readonly fromFile: ReadonlySet<MemoryConfigKey>;
  readonly problems: readonly string[];
}

export function memoryConfigPath(): string {
  return (
    process.env[MEMORY_CONFIG_ENV] ||
    join(homedir(), ".config", "zotlit", "memory.json")
  );
}

export function readMemoryConfig(
  path: string = memoryConfigPath(),
): MemoryConfigReading {
  const reading = (found: boolean, problems: string[] = []) => ({
    path,
    found,
    config: MEMORY_CONFIG_DEFAULTS,
    fromFile: new Set<MemoryConfigKey>(),
    problems,
  });
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return reading(false);
    return reading(false, [
      `${path}: ${(error as Error).message}; every value is the default`,
    ]);
  }
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    return reading(true, [
      `${path}: ${(error as Error).message}; every value is the default`,
    ]);
  }
  if (typeof file !== "object" || file === null || Array.isArray(file))
    return reading(true, [
      `${path}: the file is not a JSON object; every value is the default`,
    ]);
  const values: Partial<Record<MemoryConfigKey, unknown>> = {};
  const fromFile = new Set<MemoryConfigKey>();
  const problems: string[] = [];
  for (const [key, value] of Object.entries(file)) {
    if (!Object.hasOwn(MEMORY_SETTINGS, key)) {
      problems.push(`${path}: unknown key "${key}"; it is ignored`);
      continue;
    }
    const name = key as MemoryConfigKey;
    const setting = MEMORY_SETTINGS[name];
    if (!setting.accepts(value)) {
      problems.push(
        `${path}: "${key}" must be ${setting.expected}, not ${JSON.stringify(value)}; the default ${JSON.stringify(MEMORY_CONFIG_DEFAULTS[name])} is used`,
      );
      continue;
    }
    values[name] = value;
    fromFile.add(name);
  }
  return {
    path,
    found: true,
    config: { ...MEMORY_CONFIG_DEFAULTS, ...values } as MemoryConfig,
    fromFile,
    problems,
  };
}

export function initMemoryConfig(
  path: string = memoryConfigPath(),
): "wrote" | "kept" {
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(
      path,
      `${JSON.stringify(MEMORY_CONFIG_DEFAULTS, null, 2)}\n`,
      {
        flag: "wx",
      },
    );
    return "wrote";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return "kept";
    throw error;
  }
}

export function formatMemoryConfig(reading: MemoryConfigReading): string[] {
  return [
    `Config: ${reading.path}${reading.found ? "" : " (no file, so each value is the default)"}`,
    ...MEMORY_CONFIG_KEYS.map(
      (key) =>
        `  ${key}: ${JSON.stringify(reading.config[key])} (${reading.fromFile.has(key) ? "file" : "default"})`,
    ),
    ...reading.problems.map((problem) => `Config problem: ${problem}`),
  ];
}

export interface MacosMemory {
  readonly pressureLevel: number;
  /** kern.memorystatus_level: the active, inactive, free and speculative pages, as a percent of physical memory. */
  readonly freePercent: number;
  readonly physicalBytes: number;
  readonly compressorBytes: number;
  readonly swapUsedBytes: number;
}

export const MACOS_SYSCTL_ARGS = [
  "-n",
  "kern.memorystatus_vm_pressure_level",
  "kern.memorystatus_level",
  "hw.memsize",
  "vm.swapusage",
];

function vmStatCount(vmStat: string, label: string): number {
  const line = vmStat.split("\n").find((each) => each.startsWith(label));
  return line ? Number.parseInt(line.slice(label.length).trim(), 10) : 0;
}

function vmStatPageBytes(vmStat: string): number {
  const marker = "page size of ";
  const at = vmStat.indexOf(marker);
  return at < 0
    ? 16_384
    : Number.parseInt(vmStat.slice(at + marker.length), 10);
}

/** macOS adds swap files on demand, so "free" in `vm.swapusage` is only the unused part of the files that exist, and is 0 on a Mac with no swap file. */
function swapUsedBytes(swapUsage: string): number {
  const marker = "used = ";
  const at = swapUsage.indexOf(marker);
  return at < 0
    ? 0
    : Number.parseFloat(swapUsage.slice(at + marker.length)) * 1024 ** 2;
}

export function parseMacosMemory(sysctl: string, vmStat: string): MacosMemory {
  const [level = "", free = "", memsize = "", swapUsage = ""] = sysctl
    .trim()
    .split("\n");
  return {
    pressureLevel: Number(level),
    freePercent: Number(free),
    physicalBytes: Number(memsize),
    compressorBytes:
      vmStatCount(vmStat, "Pages occupied by compressor:") *
      vmStatPageBytes(vmStat),
    swapUsedBytes: swapUsedBytes(swapUsage),
  };
}

export function readMacosMemorySync(): MacosMemory {
  return parseMacosMemory(
    execFileSync("sysctl", MACOS_SYSCTL_ARGS, { encoding: "utf8" }),
    execFileSync("vm_stat", [], { encoding: "utf8" }),
  );
}

export const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
export const compressorPercent = (memory: MacosMemory) =>
  Math.round((memory.compressorBytes / memory.physicalBytes) * 100);

export function describeMacosMemory(memory: MacosMemory): string {
  return `macOS memory pressure ${pressureName(memory.pressureLevel)}, free ${memory.freePercent}%, compressor ${gb(memory.compressorBytes)} (${compressorPercent(memory)}% of ${gb(memory.physicalBytes)}), swap ${gb(memory.swapUsedBytes)} used`;
}

export interface HostProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly startMs: number;
  readonly command: string;
}

export type ProcessTable = ReadonlyMap<number, HostProcess>;

/** Seconds in a `ps` etime of the form [[dd-]hh:]mm:ss. */
export function elapsedSeconds(etime: string): number {
  const [days, clock] = etime.includes("-") ? etime.split("-") : ["0", etime];
  const parts = (clock ?? "").split(":").map(Number).toReversed();
  const [s = 0, m = 0, h = 0] = parts;
  return Number(days) * 86_400 + h * 3600 + m * 60 + s;
}

/** The start of a process from its etime, which counts whole seconds: now - (etime + 1) s, at or before the true start. */
export const startFromElapsed = (etime: string, nowMs: number) =>
  nowMs - (elapsedSeconds(etime) + 1) * 1000;

function leadingWords(line: string, count: number): [string[], string] {
  const words: string[] = [];
  let rest = line.trimStart();
  while (words.length < count) {
    const end = rest.search(/\s/);
    words.push(end < 0 ? rest : rest.slice(0, end));
    rest = end < 0 ? "" : rest.slice(end).trimStart();
  }
  return [words, rest];
}

export function parseProcessTable(ps: string, nowMs: number): ProcessTable {
  const table = new Map<number, HostProcess>();
  for (const line of ps.split("\n")) {
    if (!line.trim()) continue;
    const [[pid = "", ppid = "", etime = ""], command] = leadingWords(line, 3);
    table.set(Number(pid), {
      pid: Number(pid),
      ppid: Number(ppid),
      startMs: startFromElapsed(etime, nowMs),
      command,
    });
  }
  return table;
}

const instantMs = () => Temporal.Now.instant().epochMilliseconds;
const psTable = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,etime=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 ** 2,
  });

export function readProcessTable(nowMs: number): ProcessTable {
  return parseProcessTable(psTable(), nowMs);
}

export interface TimedProcessTable {
  readonly table: ProcessTable;
  readonly nowMs: number;
  readonly tookMs: number;
}

/** Reads the clock when ps has ended, so each start in the table is late by at most tookMs. */
export function readProcessTableTimed(): TimedProcessTable {
  const beforeMs = instantMs();
  const ps = psTable();
  const nowMs = instantMs();
  return {
    table: parseProcessTable(ps, nowMs),
    nowMs,
    tookMs: nowMs - beforeMs,
  };
}

export function processStartMs(pid: number): number | undefined {
  try {
    const etime = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return etime ? startFromElapsed(etime, instantMs()) : undefined;
  } catch {
    return undefined;
  }
}

export interface AdmittedRun {
  readonly pid: number;
  readonly markedMs: number;
}

export function admittedRuns(
  dir: string,
  table: ProcessTable | undefined,
): AdmittedRun[] {
  const running = join(dir, MEMORY_RUNNING);
  const runs: AdmittedRun[] = [];
  for (const name of entries(running)) {
    const pid = Number(name);
    const path = join(running, name);
    const markedMs = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (!Number.isInteger(pid) || markedMs === undefined) continue;
    const started = table ? table.get(pid)?.startMs : undefined;
    const holds = table
      ? started !== undefined && started <= markedMs
      : isAlive(pid);
    if (holds) runs.push({ pid, markedMs });
    else rmSync(path, { force: true });
  }
  return runs.toSorted((a, b) => b.markedMs - a.markedMs);
}

export interface EmulatorRecord {
  readonly holder: number;
  readonly avd: string;
  readonly startedMs: number;
}

const emulatorRecordPath = (dir: string, pid: number) =>
  join(dir, MEMORY_EMULATORS, `${pid}.json`);

export function recordEmulator(
  dir: string,
  emulator: EmulatorRecord & { readonly pid: number },
): void {
  mkdirSync(join(dir, MEMORY_EMULATORS), { recursive: true });
  const path = emulatorRecordPath(dir, emulator.pid);
  const draft = `${path}.${process.pid}.tmp`;
  const record: EmulatorRecord = {
    holder: emulator.holder,
    avd: emulator.avd,
    startedMs: emulator.startedMs,
  };
  writeFileSync(draft, JSON.stringify(record));
  renameSync(draft, path);
}

export function removeEmulator(dir: string, pid: number): void {
  rmSync(emulatorRecordPath(dir, pid), { force: true });
}

export function emulatorRecords(dir: string): Map<number, EmulatorRecord> {
  const records = new Map<number, EmulatorRecord>();
  for (const name of entries(join(dir, MEMORY_EMULATORS))) {
    if (!name.endsWith(".json")) continue;
    try {
      records.set(
        Number(name.slice(0, -".json".length)),
        JSON.parse(
          readFileSync(join(dir, MEMORY_EMULATORS, name), "utf8"),
        ) as EmulatorRecord,
      );
    } catch {
      continue;
    }
  }
  return records;
}
