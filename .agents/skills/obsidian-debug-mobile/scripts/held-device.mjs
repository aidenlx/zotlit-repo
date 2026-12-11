import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const EXIT_NO_HOLD = 5;
const IPHONE_UDID = /^[0-9A-F]{8}-[0-9A-F]{16}$|^[0-9a-f]{40}$/i;

function heldSerial() {
  const token = process.env.ZOTLIT_DEVICE_SLOT;
  const root = process.env.ZOTLIT_DEVICE_DIR || `/tmp/zotlit-device-${process.getuid()}`;
  const serial =
    existsSync(root) &&
    readdirSync(root).find((each) => {
      const owner = join(root, each, "slot-0", "owner.json");
      return existsSync(owner) && JSON.parse(readFileSync(owner, "utf8")).token === token;
    });
  if (serial) return serial;
  console.log("NO HOLD: take the Device Slot first; pnpm device-slot --help tells how");
  process.exit(EXIT_NO_HOLD);
}

export function heldDevice() {
  const serial = heldSerial();
  return { serial, platform: IPHONE_UDID.test(serial) ? "ios" : "android" };
}

export async function obsidianPage() {
  const { serial } = heldDevice();
  const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" }).trim();
  const pid = adb("shell", "pidof md.obsidian || true");
  if (!pid) throw new Error(`Obsidian does not run on ${serial}: start it with relaunch.mjs`);
  const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`);
  process.on("exit", () => adb("forward", "--remove", `tcp:${port}`));
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page =
    targets.find((t) => t.type === "page" && t.url.startsWith("http://localhost")) ??
    targets.find((t) => t.type === "page");
  if (!page) throw new Error("no WebView page");
  return page.webSocketDebuggerUrl;
}
