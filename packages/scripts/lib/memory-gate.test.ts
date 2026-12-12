import { spawn } from "node:child_process";
import { once } from "node:events";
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
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  DESKTOP_DIR_ENV,
  DESKTOP_WAIT_ENV,
  EXIT_ADMISSION_BLOCKED,
  largestHolders,
  linuxCgroupVerdict,
  linuxVerdict,
  macosCritical,
  macosVerdict,
  parseMacosMemory,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  recordAdmittedRun,
  windowsVerdict,
} from "@zotlit/config/memory-gate";
import { regex } from "@zotlit/config/regex";

const SCRIPT = join(import.meta.dirname, "../scripts/memory-gate.ts");
const GiB = 1024 * 1024;

const children: ReturnType<typeof spawn>[] = [];
let dir: string;
let journal: string;
let lastStart: string;
let pressure: string;
let probes: string;
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "memory-gate-"));
  dir = join(root, "state");
  await mkdir(dir);
  journal = join(root, "journal");
  lastStart = join(dir, "last-start");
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

const now = () => Temporal.Now.instant().toString();

const anotherRunIsRunning = () => recordAdmittedRun(dir, process.pid);

it("starts consecutive runs while pressure is normal, even after a recent start", async () => {
  await writeFile(lastStart, now());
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

it("on macOS, keeps a run waiting under memory pressure when no admitted run is running", async () => {
  await writeFile(pressure, "2");
  const alone = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await alone.until(regex("blocked by the Memory Gate"))).toContain(
    "still closed at the Admission Deadline: macOS memory pressure is warning.",
  );
  expect(await alone.exit).toBe(EXIT_ADMISSION_BLOCKED);
  expect(await ran()).toBe("");
});

const REPORT_1231 = "1 664976 1033";
const REPORT_1311 = "1 445710 1033";

it("refuses a new run on the memory of the 12:31 jetsam report, at normal pressure", async () => {
  await writeFile(pressure, REPORT_1231);
  const refused = gated({ [DESKTOP_WAIT_ENV]: "1s" });
  expect(await refused.until(regex("blocked by the Memory Gate"))).toContain(
    "still closed at the Admission Deadline: the memory compressor holds 32% of memory, at or above 25%.",
  );
  expect(await refused.exit).toBe(EXIT_ADMISSION_BLOCKED);
  expect(await ran()).toBe("");
  await writeFile(pressure, REPORT_1311);
  expect(await gated().exit).toBe(0);
  expect(await ran()).toBe("ran\n");
});

it("probes with exit 75 and the numbers while the gate is closed, and exit 0 while it is open", async () => {
  const probe = async () => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        new URL("./__fixtures__/memory-pressure.ts", import.meta.url).href,
        SCRIPT,
        "--probe",
      ],
      {
        env: {
          ...process.env,
          [DESKTOP_DIR_ENV]: dir,
          ZOTLIT_TEST_PRESSURE: pressure,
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
  await writeFile(pressure, REPORT_1231);
  expect(await probe()).toEqual({
    code: EXIT_ADMISSION_BLOCKED,
    output:
      "Memory Gate: closed: the memory compressor holds 32% of memory, at or above 25%. macOS memory pressure normal, compressor 10.1 GB (32% of 32.0 GB), 1.0 GB of swap free. Largest: com.apple.Virtua 5.6 GB, node x2 1.6 GB.\n",
  });
  await writeFile(pressure, REPORT_1311);
  expect((await probe()).code).toBe(0);
});

it("ends an admitted run at critical memory, which prints why and exits 75", async () => {
  const run = gated(
    {},
    `require("node:fs").appendFileSync(${JSON.stringify(journal)}, "ran\\n"); setInterval(() => {}, 1000)`,
  );
  while (!(await ran())) await sleep(20);
  await writeFile(pressure, "1 700000 4096");
  const guard = spawn(
    process.execPath,
    [
      "--import",
      new URL("./__fixtures__/memory-pressure.ts", import.meta.url).href,
      SCRIPT,
      "--guard",
    ],
    {
      env: {
        ...process.env,
        [DESKTOP_DIR_ENV]: dir,
        ZOTLIT_TEST_PRESSURE: pressure,
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  children.push(guard);
  expect(await run.until(regex("Memory Guard: ended"))).toContain(
    "the memory compressor holds 33% of memory, at or above 33%",
  );
  expect(await run.exit).toBe(EXIT_ADMISSION_BLOCKED);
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

it("runs at once with the gate off, with the command's exit code", async () => {
  await writeFile(lastStart, now());
  const ungated = gated({ [MEMORY_GATE_ENV]: "off" });
  expect(await ungated.exit).toBe(0);
  expect(await ran()).toBe("ran\n");
  const failing = gated({ [MEMORY_GATE_ENV]: "off" }, "process.exit(3)");
  expect(await failing.exit).toBe(3);
});

it("is skipped under a run it already admitted", async () => {
  await writeFile(lastStart, now());
  const nested = gated({ [MEMORY_GATE_ADMITTED_ENV]: "1" });
  expect(await nested.exit).toBe(0);
  expect(await ran()).toBe("ran\n");
});

it("reads the macOS memory numbers from sysctl and vm_stat", () => {
  expect(
    parseMacosMemory(
      "1\n34359738368\ntotal = 7168.00M  used = 6134.19M  free = 1033.81M  (encrypted)\n",
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               53205.\nPages occupied by compressor:            664976.\n",
    ),
  ).toEqual({
    pressureLevel: 1,
    physicalBytes: 34_359_738_368,
    compressorBytes: 664_976 * 16_384,
    swapFreeBytes: 1033.81 * 1024 ** 2,
  });
});

it("closes on the compressor share of the 12:31 jetsam report, and opens on the earlier reports", () => {
  const mac = (
    pressureLevel: number,
    compressorPages: number,
    swapFreeMiB = 1033,
  ) => ({
    pressureLevel,
    physicalBytes: 2_097_152 * 16_384,
    compressorBytes: compressorPages * 16_384,
    swapFreeBytes: swapFreeMiB * 1024 ** 2,
  });
  expect(macosVerdict(mac(1, 664_976))).toBe(
    "the memory compressor holds 32% of memory, at or above 25%",
  );
  expect(macosVerdict(mac(1, 445_710))).toBeUndefined();
  expect(macosVerdict(mac(1, 414_982))).toBeUndefined();
  expect(macosVerdict(mac(2, 0))).toBe("macOS memory pressure is warning");
  expect(macosVerdict(mac(4, 0))).toBe("macOS memory pressure is critical");

  expect(macosCritical(mac(1, 664_976))).toBeUndefined();
  expect(macosCritical(mac(2, 727_000))).toBe(
    "the memory compressor holds 35% of memory, at or above 33%",
  );
  expect(macosCritical(mac(4, 0))).toBe("macOS memory pressure is critical");
  expect(macosCritical(mac(1, 0, 200))).toBe(
    "only 200 MB of swap is free, below 256 MB",
  );

  const windows = (committedGiB: number) => ({
    TotalVisibleMemorySize: 16 * GiB,
    TotalVirtualMemorySize: 40 * GiB,
    FreeVirtualMemory: (40 - committedGiB) * GiB,
  });
  expect(windowsVerdict(windows(20))).toBeUndefined();
  expect(windowsVerdict(windows(24))).toBe(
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
  expect(linuxVerdict(meminfo(2, 4))).toBeUndefined();
  expect(linuxVerdict(meminfo(0, 8))).toBe(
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
  const missing = await cli();
  expect(missing.code).toBe(2);
  expect(missing.output).toContain("-- <command>");
});

it("reports pressure near the cgroup memory limit", () => {
  expect(linuxCgroupVerdict("4294967296\n", "4026531840\n")).toEqual({
    reason: "cgroup memory use is 94% of its limit",
  });
});

it("accepts a limited cgroup with memory to spare", () => {
  expect(linuxCgroupVerdict("4294967296", "2147483648")).toEqual({});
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
