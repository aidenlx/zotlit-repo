/**
 * A waiter of the Emulator Slot whose write of its notice into the holder's
 * record stops before the rename until <device dir>/resume exists, or 5 s.
 * It writes <device dir>/paused when it stops.
 * Usage: node slow-notice.ts <device dir>
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const [dir = ""] = process.argv.slice(2);
const owner = join(dir, "emulator-5570/slot-0/owner.json");
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to === owner) {
    fs.writeFileSync(join(dir, "paused"), "");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let step = 0; step < 500 && !fs.existsSync(join(dir, "resume")); step++)
      Atomics.wait(wait, 0, 0, 10);
  }
  rename(from, to);
};
syncBuiltinESMExports();

const { DesktopSlotBlockedError, SLOT_HOST } = await import("#desktop-slot");
const { acquireEmulatorSlot } = await import("#device-slot");
await acquireEmulatorSlot(
  {
    silenceMs: 60_000,
    waitMs: 0,
    giveNotice: true,
    signals: false,
    command: "waiter",
    worktree: "/waiter",
    log: () => undefined,
    host: {
      ...SLOT_HOST,
      env: {},
      processInfo: () => Promise.resolve({}),
      memoryGate: () => ({
        try: () => Promise.resolve({ ownAdmission: true }),
        leave: () => undefined,
      }),
    },
  },
  { dir },
).catch((error: unknown) => {
  if (!(error instanceof DesktopSlotBlockedError)) throw error;
});
