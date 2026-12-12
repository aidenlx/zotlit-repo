import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { EXIT_DEVICE_UNREACHABLE, linkProblem, readDevices } from "../../../../packages/scripts/lib/device-slot.ts";

export const EXIT_NO_HOLD = 5;
export const EXIT_UNREACHABLE = EXIT_DEVICE_UNREACHABLE;

/** The record of the hold that this call runs in: the slot-0/owner.json whose token is ZOTLIT_DEVICE_SLOT. */
function heldSlot() {
  const token = process.env.ZOTLIT_DEVICE_SLOT;
  const root = process.env.ZOTLIT_DEVICE_DIR || `/tmp/zotlit-device-${process.getuid()}`;
  for (const serial of existsSync(root) ? readdirSync(root) : []) {
    const path = join(root, serial, "slot-0", "owner.json");
    const owner = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    if (owner?.token === token) return { serial, owner };
  }
  console.log("NO HOLD: take the Device Slot first; pnpm device-slot --help tells how");
  process.exit(EXIT_NO_HOLD);
}

export async function heldDevice() {
  const { serial, owner } = heldSlot();
  const device = (await readDevices()).find((each) => each.serial === serial);
  const problem = device ? linkProblem(device) : "it is not connected to this Mac. The owner connects the cable; when the cable is in, run pnpm device-slot repair";
  if (problem) {
    console.error(`The held phone is not reachable: ${problem}. Then run pnpm device-slot status, and run this script again when it shows the phone reachable.`);
    process.exit(EXIT_UNREACHABLE);
  }
  const { token, pid, command, worktree } = owner;
  return { serial, platform: device.platform, hold: { token, pid, command, worktree } };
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
