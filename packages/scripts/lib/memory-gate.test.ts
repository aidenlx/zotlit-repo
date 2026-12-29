import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  DESKTOP_DIR_ENV,
  DESKTOP_WAIT_ENV,
  EXIT_ADMISSION_BLOCKED,
  largestHolders,
  linuxCgroupVerdict,
  linuxVerdict,
  macosVerdict,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  recordAdmittedRun,
  windowsVerdict,
} from "@zotlit/config/memory-gate";
import { endRun, MEMORY_GUARD_ENDS } from "@zotlit/config/memory-guard";
import {
  MEMORY_CONFIG_DEFAULTS,
  MEMORY_CONFIG_ENV,
  parseMacosMemory,
  readProcessTableTimed,
} from "@zotlit/config/memory-host";
import { regex } from "@zotlit/config/regex";

const SCRIPT = join(import.meta.dirname, "../scripts/memory-gate.ts");
const PRESSURE_FIXTURE = new URL(
  "./__fixtures__/memory-pressure.ts",
  import.meta.url,
).href;
const ADMITTED_RUN = join(import.meta.dirname, "__fixtures__/admitted-run.ts");
const GiB = 1024 * 1024;

const children: ReturnType<typeof spawn>[] = [];
let config: string;
let dir: string;
let journal: string;
let pressure: string;
let probes: string;
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "memory-gate-"));
  dir = join(root, "state");
  await mkdir(dir);
  journal = join(root, "journal");
  config = join(root, "memory.json");
  pressure = join(root, "pressure");
  probes = join(root, "probes");
  await writeFile(pressure, "1");
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  }
  await rm(join(dir, ".."), { recursive: true, force: true });
});

function gated(
  env: NodeJS.ProcessEnv = {},
  body?: string,
  fixture = "memory-pressure.ts",
) {
  const command =
    body ??
    `require("node:fs").appendFileSync(${JSON.stringify(journal)}, "ran\\n")`;
  const child = spawn(
    process.execPath,
    [
      "--import",
      new URL(`./__fixtures__/${fixture}`, import.meta.url).href,
      SCRIPT,
      "--",
      process.execPath,
      "-e",
      command,
    ],
    {
      env: {
        ...process.env,
        [DESKTOP_DIR_ENV]: dir,
        ZOTLIT_TEST_PRESSURE: pressure,
        ZOTLIT_TEST_PROBES: probes,
        [MEMORY_CONFIG_ENV]: config,
        [MEMORY_GATE_ENV]: "",
        [MEMORY_GATE_ADMITTED_ENV]: "",
        ...env,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  children.push(child);
  let stderr = "";
  const exit = once(child, "exit").then(([code]) => code as number | null);
  const until = (pattern: RegExp) =>
    new Promise<string>((resolve) => {
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += String(chunk);
        if (pattern.test(stderr)) resolve(stderr);
      });
      void exit.then(() => resolve(stderr));
    });
  return { child, until, exit };
}

async function ran(): Promise<string> {
  return await readFile(journal, "utf8").catch(() => "");
}

const anotherRunIsRunning = () => recordAdmittedRun(dir, process.pid);

it("starts consecutive runs while pressure is normal, even after a recent start", async () => {
  const first = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await first.exit).toBe(0);
  const second = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await second.exit).toBe(0);
  expect(await ran()).toBe("ran\nran\n");
});

it("expires a lock left by a killed run", async () => {
  const lock = join(dir, "last-start.lock");
  await mkdir(lock);
  await utimes(lock, 0, 0);
  const waiting = gated();
  expect(await waiting.exit).toBe(0);
  expect(await ran()).toBe("ran\n");
});

it("on macOS, starts a lone run under memory pressure with a warning, and keeps it waiting with loneRunWaits", async () => {
  await writeFile(pressure, "2");
  const lone = gated();
  expect(await lone.until(regex("this run starts"))).toContain(
    "Memory Gate: warning: macOS memory pressure is warning, with no other admitted run to wait for; this run starts.",
  );
  expect(await lone.exit).toBe(0);
  await writeFile(config, JSON.stringify({ loneRunWaits: true }));
  const waiting = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await waiting.until(regex("blocked by the Memory Gate"))).toContain(
    "still closed at the Admission Deadline: macOS memory pressure is warning.",
  );
  expect(await waiting.exit).toBe(EXIT_ADMISSION_BLOCKED);
  expect(await ran()).toBe("ran\n");
});

const REPORT_1231 = "1 664976";

it("admits a run on the memory of the 12:31 jetsam report, at level 1 as on next, and refuses it with gateCompressorPercent 25 and loneRunWaits", async () => {
  await writeFile(pressure, REPORT_1231);
  expect(await gated().exit).toBe(0);
  await writeFile(
    config,
    JSON.stringify({ gateCompressorPercent: 25, loneRunWaits: true }),
  );
  const refused = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  const stderr = await refused.until(regex("blocked by the Memory Gate"));
  expect(stderr).toContain(
    "Memory Gate: waiting: the memory compressor holds 32% of memory, at or above 25%. The Admission Deadline is in 1 min.",
  );
  expect(stderr).toContain(
    "still closed at the Admission Deadline: the memory compressor holds 32% of memory, at or above 25%.",
  );
  expect(stderr).toContain(
    'Do not start the run again at once: do other work, and start it again when "node packages/scripts/scripts/memory-gate.ts --probe --width 4" in ZotLit Repo prints open.',
  );
  expect(await refused.exit).toBe(EXIT_ADMISSION_BLOCKED);
  expect(await ran()).toBe("ran\n");
});

it("warns once about a bad config value and uses its default", async () => {
  await writeFile(pressure, "2");
  await writeFile(config, JSON.stringify({ loneRunWaits: "yes", extra: 1 }));
  const run = gated();
  expect(await run.until(regex("this run starts"))).toContain(
    `Memory Gate: warning: ${config}: "loneRunWaits" must be true or false, not "yes"; the default false is used; ${config}: unknown key "extra"; it is ignored.`,
  );
  expect(await run.exit).toBe(0);
});

it("probes the CPU slots for the --width of a run when cpuSlots is set", async () => {
  const probe = async (...args: string[]) => {
    const child = spawn(
      process.execPath,
      ["--import", PRESSURE_FIXTURE, SCRIPT, "--probe", ...args],
      {
        env: {
          ...process.env,
          [DESKTOP_DIR_ENV]: dir,
          [MEMORY_CONFIG_ENV]: config,
          ZOTLIT_TEST_PRESSURE: pressure,
          ZOTLIT_TEST_NO_TOP: "1",
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));
    const [code] = (await once(child, "exit")) as [number | null];
    return { code, lines: output.split("\n") };
  };
  recordAdmittedRun(dir, process.pid, 5);
  const plain = await probe();
  expect(plain.code).toBe(0);
  expect(plain.lines[0]).toBe("Memory Gate: open.");
  expect(plain.lines.filter((line) => line.startsWith("CPU slots"))).toEqual(
    [],
  );
  await writeFile(config, JSON.stringify({ cpuSlots: 5 }));
  const full = await probe();
  expect(full.code).toBe(EXIT_ADMISSION_BLOCKED);
  expect(full.lines[0]).toBe(
    "Memory Gate: closed: 5 of 5 CPU slots in use, and this run needs 4.",
  );
  expect(full.lines).toContain("CPU slots in use: 5 of 5.");
  await writeFile(config, JSON.stringify({ cpuSlots: 9 }));
  const free = await probe("--width", "4");
  expect(free.code).toBe(0);
  expect(free.lines[0]).toBe("Memory Gate: open.");
  expect(free.lines).toContain("CPU slots in use: 5 of 9.");
  const wide = await probe("--width", "5");
  expect(wide.code).toBe(EXIT_ADMISSION_BLOCKED);
  expect(wide.lines[0]).toBe(
    "Memory Gate: closed: 5 of 9 CPU slots in use, and this run needs 5.",
  );
});

it("probes with the verdict, the numbers, the config, the admitted runs and the last ends of the Memory Guard", async () => {
  const probe = async (env: NodeJS.ProcessEnv = {}) => {
    const child = spawn(
      process.execPath,
      ["--import", PRESSURE_FIXTURE, SCRIPT, "--probe"],
      {
        env: {
          ...process.env,
          [DESKTOP_DIR_ENV]: dir,
          [MEMORY_CONFIG_ENV]: config,
          ZOTLIT_TEST_PRESSURE: pressure,
          ...env,
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));
    const code = await new Promise<number | null>((resolve) =>
      child.once("exit", resolve),
    );
    return { code, output };
  };
  await writeFile(pressure, "2 664976 17 13312");
  await writeFile(
    config,
    JSON.stringify({ guardEndsRuns: true, loneRunWaits: "yes" }),
  );
  anotherRunIsRunning();
  const end = (pid: number) =>
    JSON.stringify({
      time: "2026-12-12T06:00:00Z",
      kind: "stray-emulator",
      pid,
      avd: "ZotLitE2E36",
      ageSeconds: 61,
      reason: "stray",
    });
  await writeFile(
    join(dir, MEMORY_GUARD_ENDS),
    `${[1, 2, 3, 4].map(end).join("\n")}\n`,
  );
  const closed = await probe();
  expect(closed.code).toBe(EXIT_ADMISSION_BLOCKED);
  expect(closed.output.split("\n")).toEqual([
    "Memory Gate: closed: macOS memory pressure is warning.",
    "macOS memory pressure warning, free 17%, compressor 10.1 GB (32% of 32.0 GB), swap 13.0 GB used.",
    "Largest: com.apple.Virtua 5.6 GB, node x2 1.6 GB.",
    "Admitted runs running: 1.",
    `Config: ${config}`,
    '  gatePressureLevel: "warning" (default)',
    "  gateCompressorPercent: null (default)",
    "  gateSwapUsedGb: null (default)",
    "  loneRunWaits: false (default)",
    "  cpuSlots: null (default)",
    "  maxCommitRatio: 1.25 (default)",
    "  maxCgroupUsagePercent: 90 (default)",
    '  guardLogPressureLevel: "warning" (default)',
    "  guardEndsRuns: true (file)",
    "  guardCriticalSamples: 2 (default)",
    "  guardPollSeconds: 5 (default)",
    "  guardSpacingSeconds: 15 (default)",
    "  guardKillAfterSeconds: 10 (default)",
    "  endStrayEmulators: true (default)",
    "  strayEmulatorGraceSeconds: 60 (default)",
    `Config problem: ${config}: "loneRunWaits" must be true or false, not "yes"; the default false is used`,
    "Memory Guard ends, newest last:",
    ...[2, 3, 4].map(
      (pid) =>
        `  2026-12-12T06:00:00Z stray-emulator pid ${pid} (ZotLitE2E36), age 61 s: stray`,
    ),
    "",
  ]);
  await writeFile(pressure, "1");
  const open = await probe({ ZOTLIT_TEST_NO_TOP: "1" });
  expect(open.code).toBe(0);
  expect(open.output).toContain(
    "Memory Gate: open.\nmacOS memory pressure normal",
  );
  expect(open.output).not.toContain("Largest:");
});

it("under memory pressure on Linux, a second run waits until the first one ends", async () => {
  const root = join(dir, "..");
  await writeFile(
    join(root, "meminfo"),
    "MemTotal: 16777216 kB\nMemAvailable: 0 kB\nSwapTotal: 8388608 kB\nSwapFree: 0 kB\n",
  );
  const linux = { ZOTLIT_TEST_LINUX_MEMORY: root };
  const release = join(dir, "..", "release");
  const first = gated(
    linux,
    `const fs = require("node:fs"); fs.appendFileSync(${JSON.stringify(journal)}, "first\\n"); const wait = () => fs.existsSync(${JSON.stringify(release)}) ? 0 : setTimeout(wait, 20); wait();`,
    "linux-memory.ts",
  );
  await first.until(regex("this run starts"));
  const second = gated(linux, undefined, "linux-memory.ts");
  expect(await second.until(regex("still running"))).toContain(
    "1 admitted run is still running",
  );
  expect(await ran()).toBe("first\n");
  await writeFile(release, "");
  expect(await first.exit).toBe(0);
  expect(await second.exit).toBe(0);
  expect(await ran()).toBe("first\nran\n");
});

it("gives up under memory pressure with exit 75 and runs nothing", async () => {
  anotherRunIsRunning();
  await writeFile(pressure, "2");
  const blocked = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await blocked.until(regex("blocked by the Memory Gate"))).toContain(
    "still closed at the Admission Deadline: macOS memory pressure is warning, and 1 admitted run is still running",
  );
  expect(await blocked.exit).toBe(EXIT_ADMISSION_BLOCKED);
  expect(await ran()).toBe("");
  await writeFile(pressure, "1");
  expect(await gated().exit).toBe(0);
});

it("admits the oldest waiter before a newer run", async () => {
  anotherRunIsRunning();
  await writeFile(pressure, "2");
  const older = gated(
    {},
    `require("node:fs").appendFileSync(${JSON.stringify(journal)}, "older\\n")`,
  );
  await older.until(regex("macOS memory pressure"));
  const newer = gated();
  expect(await newer.until(regex("waiting behind pid"))).toContain(
    "waiting behind pid",
  );
  await writeFile(pressure, "1");
  expect(await older.exit).toBe(0);
  expect(await newer.exit).toBe(0);
  expect(await readFile(probes, "utf8")).toBe(
    `${older.child.pid}\n${newer.child.pid}\n`,
  );
  expect((await ran()).trim().split("\n").sort()).toEqual(["older", "ran"]);
});

it("removes a killed waiter so the next run can start", async () => {
  anotherRunIsRunning();
  await writeFile(pressure, "2");
  const killed = gated();
  await killed.until(regex("macOS memory pressure"));
  killed.child.kill("SIGKILL");
  await killed.exit;
  await writeFile(pressure, "1");
  const next = gated({ [DESKTOP_WAIT_ENV]: "2s" });
  expect(await next.exit).toBe(0);
  expect(await ran()).toBe("ran\n");
});

it("with the gate off, starts at once without reading memory, records the run, and keeps the command's exit code", async () => {
  anotherRunIsRunning();
  await writeFile(pressure, "4");
  const marker = join(dir, "memory-running");
  const ungated = gated(
    { [MEMORY_GATE_ENV]: "off" },
    `require("node:fs").appendFileSync(${JSON.stringify(journal)}, String(require("node:fs").existsSync(require("node:path").join(${JSON.stringify(marker)}, String(process.ppid)))))`,
  );
  expect(await ungated.until(regex("Memory Gate: off"))).toContain(
    "Memory Gate: off: this run starts without the wait; it is recorded, so the Memory Guard can end it.",
  );
  expect(await ungated.exit).toBe(0);
  expect(await ran()).toBe("true");
  expect(existsSync(join(marker, String(ungated.child.pid)))).toBe(false);
  const failing = gated({ [MEMORY_GATE_ENV]: "off" }, "process.exit(3)");
  expect(await failing.exit).toBe(3);
});

it("is skipped under a run it already admitted", async () => {
  await writeFile(pressure, "4");
  anotherRunIsRunning();
  const nested = gated({
    [MEMORY_GATE_ADMITTED_ENV]: "1",
    [DESKTOP_WAIT_ENV]: "1s",
  });
  expect(await nested.exit).toBe(0);
  expect(await ran()).toBe("ran\n");
});

it("reads the macOS memory numbers from sysctl and vm_stat", () => {
  expect(
    parseMacosMemory(
      "1\n69\n34359738368\ntotal = 14336.00M  used = 13151.06M  free = 1184.94M  (encrypted)\n",
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               53205.\nPages occupied by compressor:            664976.\n",
    ),
  ).toEqual({
    pressureLevel: 1,
    freePercent: 69,
    physicalBytes: 34_359_738_368,
    compressorBytes: 664_976 * 16_384,
    swapUsedBytes: 13_151.06 * 1024 ** 2,
  });
});

it("closes at the configured pressure level, and on the compressor share or the used swap only when the config names one", () => {
  const mac = (
    pressureLevel: number,
    compressorPages: number,
    swapUsedGb = 0,
  ) => ({
    pressureLevel,
    freePercent: 50,
    physicalBytes: 2_097_152 * 16_384,
    compressorBytes: compressorPages * 16_384,
    swapUsedBytes: swapUsedGb * 1024 ** 3,
  });
  const defaults = MEMORY_CONFIG_DEFAULTS;
  expect(macosVerdict(mac(1, 664_976), defaults)).toBeUndefined();
  expect(macosVerdict(mac(2, 0), defaults)).toBe(
    "macOS memory pressure is warning",
  );
  expect(macosVerdict(mac(4, 0), defaults)).toBe(
    "macOS memory pressure is critical",
  );
  const critical = { ...defaults, gatePressureLevel: "critical" } as const;
  expect(macosVerdict(mac(2, 0), critical)).toBeUndefined();
  const compressor = { ...defaults, gateCompressorPercent: 25 };
  expect(macosVerdict(mac(1, 664_976), compressor)).toBe(
    "the memory compressor holds 32% of memory, at or above 25%",
  );
  expect(macosVerdict(mac(1, 445_710), compressor)).toBeUndefined();
  expect(macosVerdict(mac(1, 0, 43), defaults)).toBeUndefined();
  const swap = { ...defaults, gateSwapUsedGb: 32 };
  expect(macosVerdict(mac(1, 0, 43), swap)).toBe(
    "macOS uses 43.0 GB of swap, at or above 32 GB",
  );
  expect(macosVerdict(mac(1, 0, 31.9), swap)).toBeUndefined();

  const windows = (committedGiB: number) => ({
    TotalVisibleMemorySize: 16 * GiB,
    TotalVirtualMemorySize: 40 * GiB,
    FreeVirtualMemory: (40 - committedGiB) * GiB,
  });
  expect(windowsVerdict(windows(20), defaults)).toBeUndefined();
  expect(windowsVerdict(windows(24), defaults)).toBe(
    "memory committed at 1.50x physical, above 1.25x",
  );

  const meminfo = (availableGiB: number, swapUsedGiB: number) =>
    [
      `MemTotal:       ${16 * GiB} kB`,
      `MemFree:          123456 kB`,
      `MemAvailable:   ${availableGiB * GiB} kB`,
      `SwapTotal:      ${8 * GiB} kB`,
      `SwapFree:       ${(8 - swapUsedGiB) * GiB} kB`,
    ].join("\n");
  expect(linuxVerdict(meminfo(2, 4), defaults)).toBeUndefined();
  expect(linuxVerdict(meminfo(0, 8), defaults)).toBe(
    "memory committed at 1.50x physical, above 1.25x",
  );
});

it("documents itself under --help and rejects a missing command with exit 2", async () => {
  const cli = async (...args: string[]) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, [DESKTOP_DIR_ENV]: dir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));
    child.stderr.on("data", (chunk: Buffer) => (output += String(chunk)));
    const code = await new Promise<number | null>((resolve) =>
      child.once("exit", resolve),
    );
    return { code, output };
  };
  const help = await cli("--help");
  expect(help.code).toBe(0);
  expect(help.output).toContain(`${MEMORY_GATE_ENV}=off`);
  expect(help.output).toContain(String(EXIT_ADMISSION_BLOCKED));
  expect(help.output).toContain(MEMORY_CONFIG_ENV);
  expect(help.output).toContain("guardEndsRuns");
  const missing = await cli();
  expect(missing.code).toBe(2);
  expect(missing.output).toContain("-- <command>");
});

it("reports pressure near the cgroup memory limit", () => {
  expect(
    linuxCgroupVerdict("4294967296\n", "4026531840\n", MEMORY_CONFIG_DEFAULTS),
  ).toEqual({
    reason: "cgroup memory use is 94% of its limit",
  });
});

it("accepts a limited cgroup with memory to spare", () => {
  expect(
    linuxCgroupVerdict("4294967296", "2147483648", MEMORY_CONFIG_DEFAULTS),
  ).toEqual({});
});

it.each(["unlimited", "missing"])(
  "falls back to the host memory check when the cgroup limit is %s",
  async (limit) => {
    const root = join(dir, "..");
    if (limit === "unlimited")
      await writeFile(join(root, "memory.max"), "max\n");
    await writeFile(join(root, "memory.current"), "0\n");
    await writeFile(
      join(root, "meminfo"),
      "MemTotal: 16777216 kB\nMemAvailable: 0 kB\nSwapTotal: 8388608 kB\nSwapFree: 0 kB\n",
    );
    anotherRunIsRunning();
    const blocked = gated(
      { [DESKTOP_WAIT_ENV]: "1s", ZOTLIT_TEST_LINUX_MEMORY: root },
      undefined,
      "linux-memory.ts",
    );
    expect(await blocked.exit).toBe(EXIT_ADMISSION_BLOCKED);
    expect(await ran()).toBe("");
  },
);

it("sums the largest footprints by program", () => {
  const top = "Processes: 712 total\nPID    COMMAND          MEM\n";
  expect(
    largestHolders(
      `${top.replace("PID    ", "")}com.apple.Virtua 5716M\nnode             1181M\nnode             498M\nWindowServer     2301M\nOblivion Helper  0B\n`,
    ),
  ).toBe("com.apple.Virtua 5.6 GB, WindowServer 2.2 GB, node x2 1.6 GB");
});

it("an admitted process prints the reason of the Memory Guard on SIGTERM and exits 75, and exits 143 on a SIGTERM without a note", async () => {
  const admittedRun = async () => {
    const child = spawn(
      process.execPath,
      ["--import", PRESSURE_FIXTURE, ADMITTED_RUN],
      {
        env: {
          ...process.env,
          [DESKTOP_DIR_ENV]: dir,
          [MEMORY_CONFIG_ENV]: config,
          ZOTLIT_TEST_PRESSURE: pressure,
          [MEMORY_GATE_ENV]: "",
          [MEMORY_GATE_ADMITTED_ENV]: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.push(child);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += String(chunk)));
    const exit = once(child, "exit").then(([code]) => ({
      code: code as number | null,
      stderr,
    }));
    await once(child.stdout, "data");
    return { child, exit };
  };
  const ended = await admittedRun();
  const { table, nowMs } = readProcessTableTimed();
  endRun(
    { dir, table, nowMs },
    { pid: ended.child.pid!, markedMs: nowMs },
    "macOS memory pressure is critical",
  );
  const { code, stderr } = await ended.exit;
  expect(code).toBe(EXIT_ADMISSION_BLOCKED);
  expect(stderr).toContain("Memory Guard: ended this run at");
  expect(stderr).toContain(
    ": macOS memory pressure is critical. Do not start the run again at once",
  );
  const plain = await admittedRun();
  plain.child.kill("SIGTERM");
  expect((await plain.exit).code).toBe(128 + 15);
});
