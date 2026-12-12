import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  endRun,
  finishEndedRuns,
  guardEnds,
  guardMessage,
  MEMORY_GUARD_ENDS,
  processTree,
  pruneEmulatorRecords,
  runToEnd,
  zotlitAvd,
} from "@zotlit/config/memory-guard";
import {
  admittedRuns,
  emulatorRecords,
  isAlive,
  MEMORY_CONFIG_DEFAULTS,
  parseProcessTable,
  readProcessTable,
  recordEmulator,
} from "@zotlit/config/memory-host";

const CONFIG_DIR = join(import.meta.dirname, "../../config");
const GUARD = join(CONFIG_DIR, "memory-guard.ts");
const PRESSURE_FIXTURE = new URL(
  "./__fixtures__/memory-pressure.ts",
  import.meta.url,
).href;
const ADMITTED_RUN = join(import.meta.dirname, "__fixtures__/admitted-run.ts");

type Child = ReturnType<typeof spawn>;
const children: Child[] = [];
const outsiders: number[] = [];
let root: string;
let dir: string;
let config: string;
let pressure: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "memory-guard-"));
  dir = join(root, "state");
  mkdirSync(join(dir, "memory-running"), { recursive: true });
  config = join(root, "memory.json");
  pressure = join(root, "pressure");
  writeFileSync(pressure, "1");
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  }
  for (const pid of outsiders.splice(0))
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

const env = () => ({
  ...process.env,
  ZOTLIT_DESKTOP_DIR: dir,
  ZOTLIT_MEMORY_CONFIG: config,
  ZOTLIT_TEST_PRESSURE: pressure,
  ZOTLIT_TEST_PS_ROOT: String(process.pid),
  ZOTLIT_MEMORY_GATE: "",
  ZOTLIT_MEMORY_GATE_ADMITTED: "",
});

const nowMs = () => Temporal.Now.instant().epochMilliseconds;
const tick = () => {
  const now = nowMs();
  return { dir, table: readProcessTable(now), nowMs: now };
};
const alive = (child: Child) =>
  child.exitCode === null && child.signalCode === null;

function output(stream: NodeJS.ReadableStream) {
  let text = "";
  stream.on("data", (chunk: Buffer) => (text += String(chunk)));
  return {
    text: () => text,
    until: (holds: (text: string) => boolean, ms = 15_000) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          stream.off("data", check);
          reject(new Error(`no match in ${ms} ms; output:\n${text}`));
        }, ms);
        const check = () => {
          if (!holds(text)) return;
          clearTimeout(timer);
          stream.off("data", check);
          resolve(text);
        };
        stream.on("data", check);
        check();
      }),
  };
}

async function sleeper(body = "setInterval(() => {}, 1000)") {
  const child = spawn(
    process.execPath,
    ["-e", `${body}; console.log("ready")`],
    {
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  children.push(child);
  await once(child.stdout, "data");
  return child;
}

function mark(pid: number) {
  writeFileSync(join(dir, "memory-running", String(pid)), "");
}

function guard(args: string[] = [], script = GUARD) {
  const child = spawn(
    process.execPath,
    ["--import", PRESSURE_FIXTURE, script, ...args],
    { env: env(), stdio: ["ignore", "pipe", "inherit"] },
  );
  children.push(child);
  return { child, stdout: output(child.stdout) };
}

const readings = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.includes("Memory Guard: macOS memory pressure"));

function fakeEmulator(avdArgs: string) {
  const child = spawn("bash", [
    "-c",
    `exec -a qemu-system-aarch64 "${process.execPath}" -e "setInterval(() => {}, 1000)" -- ${avdArgs}`,
  ]);
  children.push(child);
  return { child, startedMs: nowMs(), exit: once(child, "exit") };
}

it("ends the newest admitted run first, removes its marker, and ends the next one only after the spacing", async () => {
  const older = await sleeper();
  mark(older.pid!);
  const newer = await sleeper();
  mark(newer.pid!);
  const now = tick();
  const runs = admittedRuns(dir, now.table);
  const run = runToEnd(now, runs, 15_000);
  expect(run?.pid).toBe(newer.pid);
  endRun(now, run!, "memory is critical");
  expect((await once(newer, "exit"))[1]).toBe("SIGTERM");
  expect(existsSync(join(dir, "memory-running", String(newer.pid)))).toBe(
    false,
  );
  expect(guardMessage(dir, newer.pid!)).toContain(
    "memory is critical. Do not start the run again at once",
  );
  expect(guardMessage(dir, older.pid!)).toBeUndefined();
  expect(guardEnds(dir, 3)).toEqual([
    expect.objectContaining({
      kind: "run",
      pid: newer.pid,
      reason: "memory is critical",
    }),
  ]);
  const left = admittedRuns(dir, now.table);
  expect(
    runToEnd({ dir, nowMs: now.nowMs + 14_999 }, left, 15_000),
  ).toBeUndefined();
  expect(runToEnd({ dir, nowMs: now.nowMs + 15_000 }, left, 15_000)?.pid).toBe(
    older.pid,
  );
});

it("sends SIGKILL once, only to a process of the ended run with the same start", async () => {
  const stubborn = await sleeper(
    'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)',
  );
  const reused = await sleeper(
    'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)',
  );
  const now = tick();
  endRun(
    now,
    { pid: stubborn.pid!, markedMs: now.nowMs },
    "memory is critical",
  );
  const elsewhere = new Map([
    [reused.pid!, { ...now.table.get(reused.pid!)!, startMs: 0 }],
  ]);
  endRun(
    { ...now, table: elsewhere },
    { pid: reused.pid!, markedMs: now.nowMs },
    "memory is critical",
  );
  expect(finishEndedRuns(tick(), 10_000, 0)).toEqual([]);
  expect(finishEndedRuns(tick(), 0, 0)).toEqual([stubborn.pid]);
  expect((await once(stubborn, "exit"))[1]).toBe("SIGKILL");
  expect(finishEndedRuns(tick(), 0, 0)).toEqual([]);
  expect(alive(reused)).toBe(true);
});

it("finds each descendant of a run", () => {
  const table = parseProcessTable(
    "  1     0 00 a\n 10     1 00 b\n 11    10 00 c\n 12    11 00 d\n 13    10 00 e\n 20     1 00 f\n",
    0,
  );
  expect(processTree(table, 10).map((each) => each.pid)).toEqual([
    10, 11, 13, 12,
  ]);
});

it("names the AVD of a ZotLit emulator in both forms", () => {
  expect(
    zotlitAvd(
      "/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -netdelay none -avd ZotLitE2E36 -no-window",
    ),
  ).toBe("ZotLitE2E36");
  expect(zotlitAvd("qemu-system-aarch64 @ZotLitE2E36 -no-window")).toBe(
    "ZotLitE2E36",
  );
  expect(zotlitAvd("qemu-system-aarch64 -avd Pixel_9")).toBeUndefined();
  expect(zotlitAvd("emulator -avd ZotLitE2E36")).toBeUndefined();
});

it("by default logs each reading at critical pressure and ends no run", async () => {
  writeFileSync(config, JSON.stringify({ guardPollSeconds: 0.1 }));
  writeFileSync(pressure, "4");
  const run = await sleeper();
  mark(run.pid!);
  const { stdout } = guard();
  await stdout.until((text) => readings(text).length >= 4);
  expect(readings(stdout.text())[0]).toContain(
    "Memory Guard: macOS memory pressure critical, free 50%",
  );
  expect(alive(run)).toBe(true);
  expect(existsSync(join(dir, MEMORY_GUARD_ENDS))).toBe(false);
});

it("with guardEndsRuns, ends the newest admitted run after guardCriticalSamples critical readings, and that run prints why and exits 75", async () => {
  writeFileSync(
    config,
    JSON.stringify({
      guardEndsRuns: true,
      guardPollSeconds: 0.2,
      guardSpacingSeconds: 60,
    }),
  );
  const older = await sleeper();
  mark(older.pid!);
  const newer = spawn(
    process.execPath,
    ["--import", PRESSURE_FIXTURE, ADMITTED_RUN],
    {
      env: env(),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(newer);
  const stderr = output(newer.stderr);
  await once(newer.stdout, "data");
  writeFileSync(pressure, "4");
  const exit = once(newer, "exit");
  const { stdout } = guard();
  expect((await exit)[0]).toBe(75);
  expect(stderr.text()).toContain("Memory Guard: ended this run at");
  expect(stderr.text()).toContain(
    "macOS memory pressure is critical on 2 readings in a row",
  );
  const log = await stdout.until((text) => text.includes("ended 20"));
  expect(readings(log.slice(0, log.indexOf("ended 20")))).toHaveLength(2);
  expect(alive(older)).toBe(true);
  expect(guardEnds(dir, 3)).toEqual([
    expect.objectContaining({ kind: "run", pid: newer.pid }),
  ]);
});

it(
  "removes no emulator record and ends no emulator in a reading whose ps took more than 1 s",
  { timeout: 20_000 },
  async () => {
    writeFileSync(
      config,
      JSON.stringify({ guardPollSeconds: 0.1, strayEmulatorGraceSeconds: 0 }),
    );
    writeFileSync(pressure, "1");
    const unrecorded = fakeEmulator("-avd ZotLitSlow");
    process.env.ZOTLIT_TEST_PS_DELAY_MS = "1200";
    const { stdout } = guard();
    delete process.env.ZOTLIT_TEST_PS_DELAY_MS;
    await stdout.until((text) => text.split("ps took").length > 2);
    expect(alive(unrecorded.child)).toBe(true);
    expect(existsSync(join(dir, MEMORY_GUARD_ENDS))).toBe(false);
  },
);

it("keeps the record of an emulator that started after the process table was read, and removes the record of an ended emulator", () => {
  const nowMs = 1_000_000_000;
  recordEmulator(dir, {
    pid: 4101,
    holder: 4100,
    avd: "ZotLitNew",
    startedMs: nowMs + 40,
  });
  recordEmulator(dir, {
    pid: 4102,
    holder: 4100,
    avd: "ZotLitOld",
    startedMs: nowMs - 600_000,
  });
  pruneEmulatorRecords({ dir, table: new Map(), nowMs });
  expect([...emulatorRecords(dir).keys()]).toEqual([4101]);
});

it(
  "sends SIGTERM to each stray ZotLit emulator after the grace, and spares one whose record names a live holder that the gate did not admit",
  { timeout: 20_000 },
  async () => {
    writeFileSync(
      config,
      JSON.stringify({ guardPollSeconds: 0.1, strayEmulatorGraceSeconds: 3 }),
    );
    writeFileSync(pressure, "2");
    const unrecorded = fakeEmulator("-avd ZotLitA");
    const held = fakeEmulator("-avd ZotLitB");
    const orphaned = fakeEmulator("-avd ZotLitC");
    const atForm = fakeEmulator("@ZotLitE2E36");
    const foreign = fakeEmulator("-avd Pixel_9");
    const outside = spawn(
      "bash",
      [
        "-c",
        `exec -a qemu-system-aarch64 "${process.execPath}" -e "setInterval(() => {}, 1000)" -- -avd ZotLitOutside >/dev/null 2>&1 & echo $!`,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const outsideText = output(outside.stdout);
    await once(outside, "exit");
    const outsidePid = Number(outsideText.text().trim());
    outsiders.push(outsidePid);
    for (const [emulator, holder, avd] of [
      [held, process.pid, "ZotLitB"],
      [orphaned, 999_999, "ZotLitC"],
    ] as const)
      recordEmulator(dir, {
        pid: emulator.child.pid!,
        holder,
        avd,
        startedMs: emulator.startedMs,
      });
    const { stdout } = guard();
    for (const stray of [unrecorded, orphaned, atForm]) {
      expect((await stray.exit)[1]).toBe("SIGTERM");
      // ps rounds etime, so the guard can see an age up to 2 s above the true one.
      expect(nowMs() - stray.startedMs).toBeGreaterThanOrEqual(1000);
    }
    const seen = readings(stdout.text()).length;
    await stdout.until((text) => readings(text).length >= seen + 3);
    expect(alive(held.child)).toBe(true);
    expect(alive(foreign.child)).toBe(true);
    expect(isAlive(outsidePid)).toBe(true);
    expect(
      guardEnds(dir, 5)
        .map(({ kind, pid, avd }) => ({ kind, pid, avd }))
        .toSorted((a, b) => a.pid - b.pid),
    ).toEqual(
      [
        [unrecorded, "ZotLitA"],
        [orphaned, "ZotLitC"],
        [atForm, "ZotLitE2E36"],
      ]
        .map(([emulator, avd]) => ({
          kind: "stray-emulator",
          pid: (emulator as typeof held).child.pid,
          avd,
        }))
        .toSorted((a, b) => a.pid! - b.pid!),
    );
    expect(
      readFileSync(
        join(dir, "memory-emulators", `${held.child.pid}.json`),
        "utf8",
      ),
    ).toContain("ZotLitB");
  },
);

it("runs from a copy outside the repository: --check prints a reading and the config, and --init-config writes the defaults once", async () => {
  const copy = mkdtempSync(join(tmpdir(), "memory-guard-copy-"));
  for (const name of ["memory-host.ts", "memory-guard.ts"])
    copyFileSync(join(CONFIG_DIR, name), join(copy, name));
  try {
    const run = async (args: string[]) => {
      const { child, stdout } = guard(args, join(copy, "memory-guard.ts"));
      const code = await new Promise<number | null>((resolve) =>
        child.once("exit", resolve),
      );
      return { code, text: stdout.text() };
    };
    const check = await run(["--check"]);
    expect(check.code).toBe(0);
    expect(check.text).toContain(
      "Memory Guard: macOS memory pressure normal, free 50%",
    );
    expect(check.text).toContain(
      `Config: ${config} (no file, so each value is the default)`,
    );
    expect(await run(["--init-config"])).toEqual({
      code: 0,
      text: `wrote ${config}\n`,
    });
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual(
      MEMORY_CONFIG_DEFAULTS,
    );
    writeFileSync(config, "{}");
    expect(await run(["--init-config"])).toEqual({
      code: 0,
      text: `kept ${config}\n`,
    });
    expect(readFileSync(config, "utf8")).toBe("{}");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
