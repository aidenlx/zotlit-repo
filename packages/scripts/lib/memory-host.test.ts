import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  admittedRuns,
  elapsedSeconds,
  emulatorRecords,
  MEMORY_CONFIG_DEFAULTS,
  parseProcessTable,
  readMemoryConfig,
  readProcessTableTimed,
  recordEmulator,
  removeEmulator,
} from "@zotlit/config/memory-host";

let dir: string;
const children: ReturnType<typeof spawn>[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memory-host-"));
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

it("gives the defaults when the config file is absent", () => {
  const reading = readMemoryConfig(join(dir, "memory.json"));
  expect(reading).toMatchObject({
    found: false,
    config: MEMORY_CONFIG_DEFAULTS,
    problems: [],
  });
  expect(MEMORY_CONFIG_DEFAULTS).toEqual({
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
  });
});

it("takes the values of the file, and keeps the default of a key with a wrong type or an unknown key", () => {
  const path = join(dir, "memory.json");
  writeFileSync(
    path,
    JSON.stringify({
      gatePressureLevel: "critical",
      gateCompressorPercent: 30,
      guardEndsRuns: true,
      guardCriticalSamples: 1.5,
      swapFreeMegabytes: 256,
    }),
  );
  const reading = readMemoryConfig(path);
  expect(reading.config).toEqual({
    ...MEMORY_CONFIG_DEFAULTS,
    gatePressureLevel: "critical",
    gateCompressorPercent: 30,
    guardEndsRuns: true,
  });
  expect([...reading.fromFile]).toEqual([
    "gatePressureLevel",
    "gateCompressorPercent",
    "guardEndsRuns",
  ]);
  expect(reading.problems).toEqual([
    `${path}: "guardCriticalSamples" must be a whole number of 1 or more, not 1.5; the default 2 is used`,
    `${path}: unknown key "swapFreeMegabytes"; it is ignored`,
  ]);
  writeFileSync(path, "{");
  expect(readMemoryConfig(path)).toMatchObject({
    config: MEMORY_CONFIG_DEFAULTS,
    problems: [expect.stringContaining("every value is the default")],
  });
});

it.each(["cpuSlots", "ownerSlots"])(
  "reads %s as null or a whole number of 1 or more",
  (key) => {
    const path = join(dir, "memory.json");
    const read = (value: unknown) => {
      writeFileSync(path, JSON.stringify({ [key]: value }));
      return readMemoryConfig(path);
    };
    expect(read(10)).toMatchObject({ config: { [key]: 10 }, problems: [] });
    expect(read(null)).toMatchObject({
      config: { [key]: null },
      problems: [],
    });
    for (const bad of [0, 2.5, "10"])
      expect(read(bad)).toMatchObject({
        config: { [key]: null },
        problems: [
          `${path}: "${key}" must be null or a whole number of 1 or more, not ${JSON.stringify(bad)}; the default null is used`,
        ],
      });
  },
);

it("reads the start of each process from ps", () => {
  expect(elapsedSeconds("05")).toBe(5);
  expect(elapsedSeconds("01:05")).toBe(65);
  expect(elapsedSeconds("02:01:05")).toBe(7265);
  expect(elapsedSeconds("3-02:01:05")).toBe(266_465);
  const table = parseProcessTable(
    "  10     1 01:05 /usr/bin/qemu-system-aarch64 -avd ZotLitE2E36\n  11    10    00 sleep 9\n",
    100_000,
  );
  expect([...table.values()]).toEqual([
    {
      pid: 10,
      ppid: 1,
      startMs: 100_000 - 66_000,
      command: "/usr/bin/qemu-system-aarch64 -avd ZotLitE2E36",
    },
    { pid: 11, ppid: 10, startMs: 99_000, command: "sleep 9" },
  ]);
});

it("counts a marker only when its process started before it, and removes the marker of a reused pid", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  children.push(child);
  await once(child, "spawn");
  const running = join(dir, "memory-running");
  mkdirSync(running);
  const reused = join(running, String(child.pid));
  writeFileSync(reused, "");
  utimesSync(reused, 1000, 1000);
  expect(admittedRuns(dir, readProcessTableTimed().table)).toEqual([]);
  expect(readdirSync(running)).toEqual([]);
  writeFileSync(join(running, String(process.pid)), "");
  expect(
    admittedRuns(dir, readProcessTableTimed().table).map((run) => run.pid),
  ).toEqual([process.pid]);
});

it("writes and removes an emulator record", () => {
  recordEmulator(dir, {
    pid: 42,
    holder: 7,
    avd: "ZotLitE2E36",
    startedMs: 1000,
  });
  expect(readdirSync(join(dir, "memory-emulators"))).toEqual(["42.json"]);
  expect(emulatorRecords(dir)).toEqual(
    new Map([[42, { holder: 7, avd: "ZotLitE2E36", startedMs: 1000 }]]),
  );
  removeEmulator(dir, 42);
  expect(emulatorRecords(dir).size).toBe(0);
});
