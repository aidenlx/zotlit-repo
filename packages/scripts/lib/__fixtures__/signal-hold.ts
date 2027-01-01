/**
 * A stand-in for the Vitest process of pnpm e2e:mobile: a SIGTERM and SIGINT
 * listener that exits at once, as Vitest's does, then endOnSignals, then an
 * admitted run of the Memory Gate in ZOTLIT_DESKTOP_DIR, and a held device
 * that exits 500 ms after SIGTERM, as qemu does. Each step goes to the log.
 * Usage: node signal-hold.ts <log>
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { constants } from "node:os";

import { recordAdmittedRun } from "@zotlit/config/memory-gate";
import { desktopStateDir } from "@zotlit/config/memory-host";

import type { SlotHold } from "#slot-run";
import { endOnSignals, holdInSlot } from "#slot-run";

const [log = ""] = process.argv.slice(2);
const note = (line: string) => {
  appendFileSync(log, `${line}\n`);
};

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    note(`earlier listener: ${signal}`);
    process.exit(128 + constants.signals[signal]);
  });
}
let hold: SlotHold<AsyncDisposable> | undefined;
endOnSignals(async () => {
  await hold?.end();
});
recordAdmittedRun(desktopStateDir());
hold = holdInSlot(
  {
    release: () => {
      note("released");
    },
    commandStarts: () => undefined,
    commandEnded: () => undefined,
  },
  async () => {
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
    await Promise.resolve();
    return {
      [Symbol.asyncDispose]: async () => {
        device.kill("SIGTERM");
        await gone;
      },
    };
  },
);
await hold.started;
note("booted");
setInterval(() => undefined, 1000);
