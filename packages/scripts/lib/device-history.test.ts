import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import type { HistoryLine, HoldLine, LeftLine } from "./device-history.ts";
import {
  appendHistory,
  describeHistory,
  HISTORY_FILE,
  readHistory,
  reportHistory,
  shortCommand,
} from "./device-history.ts";

const WRITER = join(import.meta.dirname, "__fixtures__/history-writer.ts");
const DAY = 24 * 3600_000;
const NOON = Temporal.Instant.from("2027-01-02T12:00:00Z").epochMilliseconds;
const at = (minutes: number) =>
  Temporal.Instant.fromEpochMilliseconds(NOON + minutes * 60_000).toString();

const run = {
  token: "t",
  command: "check.mjs",
  worktree: "/repo/zotlit-repo.fix-a",
  session: "0123456789",
} as const;

function held({
  device = "iPad 10",
  kind = "exact",
  platform = "ios",
  queued,
  admitted,
  released,
  ...rest
}: Partial<HoldLine> & {
  kind?: "exact" | "class";
  platform?: "ios" | "android";
  queued: number;
  admitted: number;
  released: number;
}): HoldLine {
  return {
    event: "hold",
    ...run,
    device,
    wish: { kind, platform },
    queuedAt: at(queued),
    admittedAt: at(admitted),
    releasedAt: at(released),
    outcome: { kind: "exit", code: 0 },
    ...rest,
  };
}

function left(
  waitedFor: string[],
  { queued, leftAt }: { queued: number; leftAt: number },
): LeftLine {
  return {
    event: "left",
    ...run,
    wish: { kind: "class", platform: "ios" },
    queuedAt: at(queued),
    waitedFor,
    leftAt: at(leftAt),
    outcome: { kind: "deadline" },
  };
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "device-history-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("the history file", () => {
  it("keeps each whole line of four processes that write at once, also when it starts a new file", async () => {
    const dir = await tempDir();
    const writers = ["a", "b", "c", "d"];
    const lines = 300;
    const bytes = Buffer.byteLength(
      JSON.stringify(left(["a-000"], { queued: 0, leftAt: 0 })),
    );
    const cap = Math.round(bytes * lines * writers.length * 0.6);
    const codes = await Promise.all(
      writers.map(async (name) => {
        const child = spawn(
          process.execPath,
          [WRITER, dir, name, String(lines), String(cap)],
          { stdio: "inherit" },
        );
        return (await once(child, "close"))[0] as number;
      }),
    );
    expect(codes).toEqual([0, 0, 0, 0]);
    expect(existsSync(join(dir, `${HISTORY_FILE}.1`))).toBe(true);
    const tokens = (await readHistory(dir)).map(({ token }) => token);
    expect(tokens.toSorted()).toEqual(
      writers.flatMap((name) =>
        Array.from(
          { length: lines },
          (_, index) => `${name}-${String(index).padStart(3, "0")}`,
        ),
      ),
    );
  });

  it("stays below two files of the cap and keeps the last lines", async () => {
    const dir = await tempDir();
    const cap = 2000;
    for (let index = 0; index < 100; index++)
      appendHistory(
        dir,
        { ...left(["iPad 10"], { queued: 0, leftAt: 0 }), token: `${index}` },
        cap,
      );
    const files = await readdir(dir);
    expect(files.toSorted()).toEqual([HISTORY_FILE, `${HISTORY_FILE}.1`]);
    for (const file of files)
      expect((await stat(join(dir, file))).size).toBeLessThan(cap + 500);
    const kept = (await readHistory(dir)).map(({ token }) => Number(token));
    expect(kept.length).toBeGreaterThan(5);
    expect(kept).toEqual(
      Array.from(
        { length: kept.length },
        (_, index) => 100 - kept.length + index,
      ),
    );
  });

  it("names a command by its device and its path in the worktree, and not by a serial", () => {
    const command = `/opt/node/bin/node /repo/w/.scratch/check.mjs\n  --phone SERIAL0 ${"x".repeat(200)}`;
    const short = shortCommand(command, {
      worktree: "/repo/w",
      names: [["SERIAL0", "Pixel 7a"]],
    });
    expect(short).toMatch(/^node \.scratch\/check\.mjs --phone Pixel 7a x+…$/);
    expect(short).toHaveLength(160);
  });
});

describe("the report of the history", () => {
  const report = (
    lines: readonly HistoryLine[],
    options: { sinceMs?: number; device?: string } = {},
  ) => reportHistory(lines, { now: NOON, sinceMs: DAY, ...options });

  it("gives the busy share, the waits and the short holds that waited long for each device", () => {
    const { devices } = report([
      held({ queued: -102, admitted: -100, released: -90, readyAt: at(-99) }),
      held({ queued: -101, admitted: -90, released: -88, readyAt: at(-90) }),
      held({ queued: -88, admitted: -88, released: -86 }),
      held({ queued: -66, admitted: -50, released: -34 }),
      left(["iPhone SE", "iPad 10"], { queued: -30, leftAt: -10 }),
    ]);
    expect(devices).toEqual([
      {
        device: "iPad 10",
        holds: 4,
        busyShare: 0.3,
        prepShareOfHeld: 1 / 12,
        medianWaitMs: 6.5 * 60_000,
        p90WaitMs: 14.5 * 60_000,
        shortHolds: 2,
        shortHoldsAfterLongWait: 1,
        leftWithNoDevice: 1,
      },
      expect.objectContaining({
        device: "iPhone SE",
        holds: 0,
        busyShare: 0,
        leftWithNoDevice: 1,
      }),
    ]);
  });

  it("counts a run for a class with the device that it got, beside the runs that named one device", () => {
    const { classes, devices } = report([
      held({ kind: "class", queued: -40, admitted: -40, released: -30 }),
      held({
        kind: "class",
        device: "iPhone SE",
        queued: -40,
        admitted: -38,
        released: -36,
        outcome: { kind: "unreachable" },
      }),
      held({ kind: "class", queued: -40, admitted: -30, released: -20 }),
      held({
        device: "iPhone SE",
        queued: -50,
        admitted: -30,
        released: -20,
      }),
      left(["iPhone SE", "iPad 10"], { queued: -30, leftAt: -10 }),
    ]);
    expect(classes).toEqual([
      {
        platform: "ios",
        runs: 3,
        got: { "iPad 10": 2 },
        leftWithNoDevice: 1,
        medianWaitMs: 5 * 60_000,
        namedDeviceMedianWaitMs: 20 * 60_000,
      },
    ]);
    expect(devices.map(({ device, holds }) => [device, holds])).toEqual([
      ["iPad 10", 2],
      ["iPhone SE", 1],
    ]);
  });

  it("takes the runs that ended since a time, and only the part of a hold in it", () => {
    const early = held({ queued: -90, admitted: -80, released: -61 });
    const across = held({ queued: -75, admitted: -70, released: -45 });
    const { from, runs, devices } = report([early, across], {
      sinceMs: 3600_000,
    });
    expect(from).toBe(at(-60));
    expect(runs).toEqual([across]);
    expect(devices[0]).toMatchObject({
      holds: 1,
      busyShare: 0.25,
      medianWaitMs: 5 * 60_000,
    });
  });

  it("takes the runs of a platform, or of a device by a part of its name", () => {
    const ipad = held({ queued: -9, admitted: -9, released: -8 });
    const pixel = held({
      device: "Pixel 7a",
      platform: "android",
      queued: -7,
      admitted: -7,
      released: -6,
    });
    const gone = left(["iPad 10", "iPhone SE"], { queued: -5, leftAt: -4 });
    const lines = [ipad, pixel, gone];
    expect(report(lines, { device: "ios" }).runs).toEqual([ipad, gone]);
    expect(report(lines, { device: "iphone" }).runs).toEqual([gone]);
    expect(report(lines, { device: "pixel" }).runs).toEqual([pixel]);
  });

  it("prints each run with its steps, in the time of the Mac", () => {
    const shown = describeHistory(
      report([
        held({
          kind: "class",
          queued: -40,
          admitted: -25,
          readyAt: at(-24.5),
          endedAt: at(-21),
          released: -20.9,
        }),
        left(["iPad 10", "iPhone SE"], { queued: -30, leftAt: -10 }),
        held({
          queued: -9,
          admitted: -9,
          released: -8,
          estimatedRelease: true,
          outcome: { kind: "holder-gone" },
        }),
      ]),
      "Asia/Shanghai",
    );
    const rows = shown.split("\n").map((row) => row.trim().split(/\s{2,}/));
    expect(rows).toContainEqual([
      "01-02 19:39:06",
      "iPad 10 (--device ios)",
      "zotlit-repo.fix-a 01234567",
      "15m00s",
      "30s",
      "3m30s",
      "6s",
      "exit 0",
      "check.mjs",
    ]);
    expect(rows).toContainEqual([
      "01-02 19:50:00",
      "iPad 10 or iPhone SE (--device ios)",
      "zotlit-repo.fix-a 01234567",
      "20m00s",
      "-",
      "-",
      "-",
      "left: deadline",
      "check.mjs",
    ]);
    expect(shown).toMatch(/~01-02 19:52:00 .* holder-gone /);
  });
});
