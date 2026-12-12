import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { DESKTOP_DIR_ENV } from "@zotlit/config/memory-gate";
import { endRun } from "@zotlit/config/memory-guard";
import { readProcessTable } from "@zotlit/config/memory-host";
import { regex } from "@zotlit/config/regex";

import { holdInSlot } from "./slot-run.ts";

const FIXTURE = join(import.meta.dirname, "__fixtures__/held-device.ts");
const DEVICE_LINE = regex("^device (?<pid>\\d+)$", "m");

function stoppable(events: string[], name: string) {
  return {
    [Symbol.asyncDispose]: async () => {
      await Promise.resolve();
      events.push(`${name} stopped`);
    },
  };
}

describe("a device held in a slot", () => {
  it("releases the slot after the device has stopped", async () => {
    const events: string[] = [];
    const hold = holdInSlot({ release: () => events.push("released") }, () =>
      Promise.resolve(stoppable(events, "device")),
    );
    await hold.started;
    await hold.end();
    expect(events).toEqual(["device stopped", "released"]);
  });

  it("ends a start that is still running, and releases the slot after it", async () => {
    const events: string[] = [];
    const hold = holdInSlot(
      { release: () => events.push("released") },
      (signal) =>
        new Promise<AsyncDisposable>((_done, fail) => {
          signal.addEventListener("abort", () => {
            events.push("start ended");
            fail(new Error("the boot was ended"));
          });
        }),
    );
    await Promise.all([hold.end(), hold.end()]);
    await expect(hold.started).rejects.toThrow("the boot was ended");
    expect(events).toEqual(["start ended", "released"]);
  });

  it("releases the slot when the start fails", async () => {
    const events: string[] = [];
    const hold = holdInSlot({ release: () => events.push("released") }, () =>
      Promise.reject(new Error("no boot")),
    );
    await expect(hold.started).rejects.toThrow("no boot");
    await hold.end();
    expect(events).toEqual(["released"]);
  });
});

describe.skipIf(process.platform === "win32")(
  "a run with a device",
  { timeout: 30_000 },
  () => {
    async function run({
      bootMs = 0,
      capMs = 0,
      command,
    }: {
      bootMs?: number;
      capMs?: number;
      command: string[];
    }) {
      const dir = await mkdtemp(join(tmpdir(), "slot-run-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const log = join(dir, "log");
      const machine = join(dir, "machine");
      const child = spawn(
        process.execPath,
        [
          FIXTURE,
          join(dir, "slot"),
          log,
          String(bootMs),
          String(capMs),
          "--",
          ...command,
        ],
        {
          stdio: ["ignore", "ignore", "pipe"],
          env: { ...process.env, [DESKTOP_DIR_ENV]: machine },
        },
      );
      onTestFinished(() => void child.kill("SIGKILL"));
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += String(chunk)));
      const closed = once(child, "close");
      const events = async () =>
        (await readFile(log, "utf8").catch(() => ""))
          .trim()
          .split("\n")
          .map((line) => line.replace(/^device \d+$/, "device"));
      return {
        child,
        machine,
        stderr: () => stderr,
        events,
        until: async (event: string) => {
          await expect.poll(events, { timeout: 10_000 }).toContain(event);
        },
        end: async () => {
          const [code] = (await closed) as [number | null];
          const lines = await readFile(log, "utf8");
          const pid = Number(DEVICE_LINE.exec(lines)?.groups.pid);
          return { code, events: await events(), deviceAlive: alive(pid) };
        },
      };
    }

    const STOPPED = ["device gone", "released"];

    it("stops the device when the command ends, and then releases the slot", async () => {
      const held = await run({
        command: [process.execPath, "-e", "process.exit(3)"],
      });
      expect(await held.end()).toEqual({
        code: 3,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
    });

    it("stops a device that is still booting on SIGTERM, and then releases the slot", async () => {
      const held = await run({ bootMs: 60_000, command: ["sleep", "60"] });
      await held.until("device");
      held.child.kill("SIGTERM");
      expect(await held.end()).toEqual({
        code: 143,
        events: ["acquired", "device", ...STOPPED],
        deviceAlive: false,
      });
    });

    it("ends the command on SIGTERM, then stops the device, then releases the slot", async () => {
      const held = await run({ command: ["sleep", "60"] });
      await held.until("booted");
      held.child.kill("SIGTERM");
      expect(await held.end()).toEqual({
        code: 143,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
    });

    it("stops the device at the cap of a hand hold, and then releases the slot", async () => {
      const held = await run({ capMs: 1000, command: ["sleep", "60"] });
      expect(await held.end()).toEqual({
        code: 76,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
    });

    it("stops the device and exits 75 with the reason when the Memory Guard ends the run", async () => {
      const held = await run({ command: ["sleep", "60"] });
      await held.until("booted");
      const nowMs = Temporal.Now.instant().epochMilliseconds;
      endRun(
        { dir: held.machine, table: readProcessTable(nowMs), nowMs },
        { pid: held.child.pid!, markedMs: nowMs },
        "macOS memory pressure is critical",
      );
      expect(await held.end()).toEqual({
        code: 75,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
      expect(held.stderr()).toContain(
        "Memory Guard: ended this run at",
      );
      expect(held.stderr()).toContain(": macOS memory pressure is critical.");
    });
  },
);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
