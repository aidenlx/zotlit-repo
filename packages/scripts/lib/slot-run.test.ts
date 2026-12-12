import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { DESKTOP_DIR_ENV } from "@zotlit/config/memory-gate";
import { endRun } from "@zotlit/config/memory-guard";
import { readProcessTable } from "@zotlit/config/memory-host";
import { regex } from "@zotlit/config/regex";

import { holdInSlot } from "./slot-run.ts";

const FIXTURE = join(import.meta.dirname, "__fixtures__/held-device.ts");
const SIGNAL_FIXTURE = join(import.meta.dirname, "__fixtures__/signal-hold.ts");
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

  it("settles after the command has ended and before it releases the slot", async () => {
    const events: string[] = [];
    let endCommand = () => undefined as void;
    const commandGone = new Promise<void>((done) => {
      endCommand = () => {
        events.push("command gone");
        done();
      };
    });
    const hold = holdInSlot(
      { release: () => events.push("released") },
      undefined,
      () => {
        events.push("settled");
        return Promise.resolve();
      },
    );
    const ended = hold.end(commandGone);
    endCommand();
    await ended;
    expect(events).toEqual(["command gone", "settled", "released"]);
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
      dir: shared,
      env = {},
    }: {
      bootMs?: number;
      capMs?: number;
      command: string[];
      dir?: string;
      env?: Record<string, string>;
    }) {
      const dir = shared ?? (await mkdtemp(join(tmpdir(), "slot-run-")));
      const own = await mkdtemp(join(dir, "run-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const log = join(own, "log");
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
          env: { ...process.env, [DESKTOP_DIR_ENV]: machine, ...env },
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
        dir,
        slot: join(dir, "slot"),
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
      expect(held.stderr()).toContain("Memory Guard: ended this run at");
      expect(held.stderr()).toContain(": macOS memory pressure is critical.");
    });

    it("stops the device at once on SIGTERM, ends a command that keeps running after the grace, and then releases the slot", async () => {
      const dir = await mkdtemp(join(tmpdir(), "slot-run-"));
      const trapped = join(dir, "trapped");
      const held = await run({
        dir,
        command: ["sh", "-c", `trap "" TERM; touch ${trapped}; sleep 60`],
      });
      await expect
        .poll(() => existsSync(trapped), { timeout: 10_000 })
        .toBe(true);
      held.child.kill("SIGTERM");
      await held.until("device gone");
      expect(await held.events()).not.toContain("released");
      expect(await held.end()).toEqual({
        code: 143,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
    });

    it("stops the device and then releases the slot when the slot record cannot take the command's process group", async () => {
      const held = await run({
        command: ["sleep", "60"],
        env: { HELD_DEVICE_SLOT: "read-only" },
      });
      expect(await held.end()).toEqual({
        code: 1,
        events: ["acquired", "device", "booted", ...STOPPED],
        deviceAlive: false,
      });
      expect(held.stderr()).toContain("EACCES");
    });

    const PHONE = { HELD_DEVICE_SETTLE: "1" };
    const SETTLED = ["acquired", "settle, command gone", "released"];

    it("settles a hold of a phone after its command ends, and then releases the slot", async () => {
      const held = await run({
        command: [process.execPath, "-e", "process.exit(3)"],
        env: PHONE,
      });
      expect((await held.end()).events).toEqual(SETTLED);
    });

    it("ends the processes that its command left running before it settles a hold of a phone", async () => {
      const dir = await mkdtemp(join(tmpdir(), "slot-run-"));
      const left = join(dir, "left");
      const held = await run({
        dir,
        command: [
          "sh",
          "-c",
          `sleep 60 >/dev/null 2>&1 & echo $! > ${left}; sleep 1`,
        ],
        env: PHONE,
      });
      expect((await held.end()).events).toEqual(SETTLED);
      expect(alive(Number(await readFile(left, "utf8")))).toBe(false);
    });

    it("ends the processes that its command left running when it stops the device", async () => {
      const dir = await mkdtemp(join(tmpdir(), "slot-run-"));
      const left = join(dir, "left");
      const held = await run({
        dir,
        command: [
          "sh",
          "-c",
          `sleep 60 >/dev/null 2>&1 & echo $! > ${left}; exit 3`,
        ],
      });
      expect(await held.end()).toMatchObject({ code: 3, deviceAlive: false });
      expect(alive(Number(await readFile(left, "utf8")))).toBe(false);
    });

    it("settles a hold of a phone after SIGTERM has ended its command", async () => {
      const held = await run({ command: ["sleep", "60"], env: PHONE });
      await expect
        .poll(
          async () =>
            (
              await readFile(
                join(held.slot, "slot-0/owner.json"),
                "utf8",
              ).catch(() => "")
            ).includes('"pgid"'),
          { timeout: 10_000 },
        )
        .toBe(true);
      held.child.kill("SIGTERM");
      expect(await held.end()).toMatchObject({ code: 143, events: SETTLED });
    });

    it("settles a hold of a phone that ends with exit 76", async () => {
      const held = await run({
        capMs: 1000,
        command: ["sleep", "60"],
        env: PHONE,
      });
      expect(await held.end()).toMatchObject({ code: 76, events: SETTLED });
    });

    it("leaves the settle of a phone to the outer run when a command runs inside its hold", async () => {
      const outer = await run({ command: ["sleep", "60"], env: PHONE });
      await outer.until("acquired");
      const { token } = JSON.parse(
        await readFile(join(outer.slot, "slot-0/owner.json"), "utf8"),
      ) as { token: string };
      const inner = await run({
        dir: outer.dir,
        command: ["true"],
        env: { ...PHONE, ZOTLIT_DEVICE_SLOT: token },
      });
      expect((await inner.end()).events).toEqual(["acquired", "released"]);
      outer.child.kill("SIGTERM");
      expect((await outer.end()).events).toEqual(SETTLED);
    });

    it("runs a command inside the hold of another run on that run's device, with no second start", async () => {
      const outer = await run({ command: ["sleep", "60"] });
      await outer.until("booted");
      const { token } = JSON.parse(
        await readFile(join(outer.slot, "slot-0/owner.json"), "utf8"),
      ) as { token: string };
      const inner = await run({
        dir: outer.dir,
        command: ["true"],
        env: { ZOTLIT_DEVICE_SLOT: token },
      });
      expect(await inner.end()).toEqual({
        code: 0,
        events: ["acquired", "released"],
        deviceAlive: false,
      });
      expect(await outer.events()).toEqual(["acquired", "device", "booted"]);
      outer.child.kill("SIGTERM");
      expect((await outer.end()).deviceAlive).toBe(false);
    });

    it("leaves no claimed slot and no ticket when a signal comes during the wait at the Memory Gate", async () => {
      const held = await run({
        command: ["true"],
        env: { HELD_DEVICE_GATE: "closed" },
      });
      await held.until("gate");
      held.child.kill("SIGTERM");
      expect((await held.end()).code).toBe(143);
      expect(existsSync(join(held.slot, "slot-0"))).toBe(false);
      expect(await readdir(join(held.slot, "queue"))).toEqual([]);
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "a hold in a process with earlier signal listeners",
  { timeout: 30_000 },
  () => {
    async function start() {
      const dir = await mkdtemp(join(tmpdir(), "signal-hold-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const log = join(dir, "log");
      const machine = join(dir, "machine");
      const child = spawn(process.execPath, [SIGNAL_FIXTURE, log], {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, [DESKTOP_DIR_ENV]: machine },
      });
      onTestFinished(() => void child.kill("SIGKILL"));
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += String(chunk)));
      const closed = once(child, "close");
      const events = async () =>
        (await readFile(log, "utf8").catch(() => ""))
          .trim()
          .split("\n")
          .map((line) => line.replace(/^device \d+$/, "device"));
      await expect.poll(events, { timeout: 10_000 }).toContain("booted");
      return {
        child,
        machine,
        stderr: () => stderr,
        end: async () => {
          const [code] = (await closed) as [number | null];
          return { code, events: await events() };
        },
      };
    }

    it.each(["SIGTERM", "SIGINT"] as const)(
      "stops the device and releases the slot before the earlier listener gets %s",
      async (signal) => {
        const held = await start();
        held.child.kill(signal);
        expect(await held.end()).toEqual({
          code: 128 + constants.signals[signal],
          events: [
            "device",
            "booted",
            "device gone",
            "released",
            `earlier listener: ${signal}`,
          ],
        });
      },
    );

    it("stops the device, releases the slot and exits 75 when the Memory Guard ends the run", async () => {
      const held = await start();
      const nowMs = Temporal.Now.instant().epochMilliseconds;
      endRun(
        { dir: held.machine, table: readProcessTable(nowMs), nowMs },
        { pid: held.child.pid!, markedMs: nowMs },
        "macOS memory pressure is critical",
      );
      expect(await held.end()).toEqual({
        code: 75,
        events: ["device", "booted", "device gone", "released"],
      });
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
