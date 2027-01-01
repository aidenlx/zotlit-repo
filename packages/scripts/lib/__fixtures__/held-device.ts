/**
 * A device-slot run whose device is a stand-in for the emulator: a process
 * that exits 500 ms after SIGTERM, as qemu does. Each step goes to the log.
 * It is an admitted run of the Memory Gate in ZOTLIT_DESKTOP_DIR. With
 * HELD_DEVICE_GATE=sigterm-at-refusal, the Memory Gate stays closed and each
 * try sends this process SIGTERM; with HELD_DEVICE_SLOT=read-only, the record
 * of the slot cannot change. With HELD_DEVICE_SETTLE=1, it holds a phone: no
 * device starts, and the settle step logs whether the command's process group
 * is still there.
 * Usage: node held-device.ts <slot dir> <log> <boot ms> <cap ms> -- <command...>
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { recordAdmittedRun } from "@zotlit/config/memory-gate";
import { desktopStateDir } from "@zotlit/config/memory-host";

import { acquireDesktopSlot, SLOT_HOST } from "#desktop-slot";
import { runHeld } from "#slot-run";

const [dir = "", log = "", bootMs = "0", capMs = "0", , ...command] =
  process.argv.slice(2);
const note = (line: string) => {
  appendFileSync(log, `${line}\n`);
};

await runHeld({
  command,
  slotName: "Emulator Slot",
  acquire: async (hold) => {
    const slot = await acquireDesktopSlot({
      ...hold,
      dir,
      admission: {
        dir: () => dir,
        tokenEnv: "ZOTLIT_DEVICE_SLOT",
        memoryGate: true,
        display: false,
        givesNoticeByDefault: false,
        slotName: "Emulator Slot",
        queueName: "Device Queue",
      },
      worktree: "/held-device",
      manual: true,
      ...(capMs === "0" ? {} : { capMs: Number(capMs) }),
      pollMs: 50,
      host: {
        ...SLOT_HOST,
        env: { ZOTLIT_DEVICE_SLOT: process.env.ZOTLIT_DEVICE_SLOT },
        memoryGate: () => ({
          try: () => {
            if (process.env.HELD_DEVICE_GATE === "sigterm-at-refusal") {
              note("gate");
              process.kill(process.pid, "SIGTERM");
              return Promise.resolve({ wait: "the test keeps it closed" });
            }
            recordAdmittedRun(desktopStateDir());
            return Promise.resolve({ ownAdmission: true });
          },
          leave: () => undefined,
        }),
      },
    });
    note("acquired");
    const record = join(dir, "slot-0");
    if (process.env.HELD_DEVICE_SLOT === "read-only") chmodSync(record, 0o555);
    return {
      ...slot,
      release: () => {
        note("released");
        if (process.env.HELD_DEVICE_SLOT === "read-only")
          chmodSync(record, 0o755);
        slot.release();
      },
    };
  },
  ...(process.env.HELD_DEVICE_SETTLE === "1"
    ? {
        settle: (slot) => {
          const { pgid } = JSON.parse(
            readFileSync(join(slot.dir, "slot-0", "owner.json"), "utf8"),
          ) as { pgid: number };
          note(`settle, command ${groupAlive(pgid) ? "running" : "gone"}`);
          return Promise.resolve();
        },
      }
    : { start }),
});

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

async function start(signal: AbortSignal) {
  const device = spawn(
    process.execPath,
    [
      "-e",
      "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500)); setInterval(() => {}, 1000);",
    ],
    { stdio: "ignore" },
  );
  note(`device ${device.pid}`);
  const gone = once(device, "exit").then(() => {
    note("device gone");
  });
  const stop = async () => {
    device.kill("SIGTERM");
    await gone;
  };
  try {
    await delay(Number(bootMs), undefined, { signal });
  } catch (error) {
    await stop();
    throw error;
  }
  note("booted");
  return { [Symbol.asyncDispose]: stop };
}
