import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { EXIT_DEVICE_UNREACHABLE, linkProblem, readDevices } from "../../../../packages/scripts/lib/device-slot.ts";

export const EXIT_NO_HOLD = 5;
export const EXIT_UNREACHABLE = EXIT_DEVICE_UNREACHABLE;

/**
 * The record of the hold that this call runs in: the slot-0/owner.json whose
 * token is ZOTLIT_DEVICE_SLOT, when the holder's process is an ancestor of this
 * one. A call outside the command of the hold would outlive its end.
 */
function heldSlot() {
  const token = process.env.ZOTLIT_DEVICE_SLOT;
  const root = process.env.ZOTLIT_DEVICE_DIR || `/tmp/zotlit-device-${process.getuid()}`;
  for (const serial of existsSync(root) ? readdirSync(root) : []) {
    const path = join(root, serial, "slot-0", "owner.json");
    const owner = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    if (owner?.token !== token) continue;
    if (runsInside(owner.pid)) return { serial, owner, dir: join(root, serial) };
    console.log(`NO HOLD: this call runs outside the command of the hold of pid ${owner.pid} (${owner.command}). A hold covers only its command and the processes that it starts: put the call in that command, or run it in a hold of its own with pnpm device-slot run`);
    process.exit(EXIT_NO_HOLD);
  }
  console.log("NO HOLD: take the Device Slot first; pnpm device-slot --help tells how");
  process.exit(EXIT_NO_HOLD);
}

function runsInside(holder) {
  const parents = new Map(
    execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number)),
  );
  for (let pid = process.pid, steps = 0; pid > 1 && steps < 64; pid = parents.get(pid) ?? 1, steps++) if (pid === holder) return true;
  return false;
}

export async function heldDevice() {
  const { serial, owner, dir } = heldSlot();
  const device = (await readDevices()).find((each) => each.serial === serial);
  const problem = device ? linkProblem(device) : "it is not connected to this Mac. The owner connects the cable; when the cable is in, run pnpm device-slot repair";
  if (problem) {
    console.error(`The held phone is not reachable: ${problem}. Then run pnpm device-slot status, and run this script again when it shows the phone reachable.`);
    process.exit(EXIT_UNREACHABLE);
  }
  const { token, pid, command, worktree } = owner;
  return { serial, platform: device.platform, dir, hold: { token, pid, command, worktree } };
}

export async function obsidianPage() {
  const { serial } = await heldDevice();
  const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" }).trim();
  const pid = adb("shell", "pidof md.obsidian || true");
  if (!pid) throw new Error("Obsidian does not run on the phone: start it with relaunch.mjs");
  const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
  process.on("exit", () => adb("forward", "--remove", `tcp:${port}`));
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page =
    targets.find((t) => t.type === "page" && t.url.startsWith("http://localhost")) ??
    targets.find((t) => t.type === "page");
  if (!page) throw new Error("Obsidian has no WebView page: start it again with relaunch.mjs");
  return page.webSocketDebuggerUrl;
}
