#!/usr/bin/env node
import { adb, APP, appPid, cli, EXIT_RESTARTED, EXIT_USAGE, fail, heldDevice, launchIos, ping, sleep, waitForPage } from "./phone.mjs";

const { values } = cli({
  usage: "background.mjs [--seconds <n>]",
  options: { seconds: { type: "string", default: "20" } },
  positionals: [0, 0],
  help: `
Sends Obsidian to the background on the held phone, waits, and brings the same
process back to the front. The page keeps its state: globals, timers, sockets.
Run it inside pnpm device-slot run --device pixel|iphone.

  Android: the Home key, then the launcher intent (monkey), which resumes the task.
  iPhone:  Settings to the front, then Obsidian, both with
           pymobiledevice3 developer dvt launch --no-kill-existing.

--seconds <n>   time in the background (default 20).

It reads the pid and the page's performance.timeOrigin before and after. To
start Obsidian again with a new page, run relaunch.mjs.

Exit codes: 0 the same page came back; 1 a step failed (the message says what
to do); 2 usage error; 3 Obsidian started again, and the page state is gone;
5 no hold.`,
});

const seconds = Number(values.seconds);
if (!(seconds >= 0)) fail("--seconds takes a number of seconds", EXIT_USAGE);
const device = heldDevice();
try {
  const before = await ping(device);
  if (before.visibility !== "visible") throw new Error("Obsidian is not in front (visibility " + before.visibility + "): unlock the phone and bring Obsidian forward");
  const pid = await appPid(device);
  if (device.platform === "android") await adb(device, ["shell", "input keyevent KEYCODE_HOME"]);
  else await launchIos(device, "com.apple.Preferences", { restart: false });
  const left = Date.now();
  console.log("Obsidian is in the background (pid " + pid + "); back in " + seconds + " s");
  await sleep(seconds * 1000);
  if (device.platform === "android") await adb(device, ["shell", "monkey -p " + APP + " -c android.intent.category.LAUNCHER 1"]);
  else await launchIos(device, APP, { restart: false });
  const away = Math.round((Date.now() - left) / 1000);
  const after = await waitForPage(device, (state) => state.visibility === "visible", 60);
  const pidAfter = await appPid(device);
  if (pidAfter !== pid || Math.abs(after.timeOrigin - before.timeOrigin) > 1000) {
    console.log("Obsidian started again: pid " + pid + " -> " + pidAfter + ", page loaded " + new Date(after.timeOrigin).toISOString() + ". The page state is gone.");
    process.exit(EXIT_RESTARTED);
  }
  console.log("Obsidian came back after " + away + " s in the background with no restart: pid " + pidAfter + ", page loaded " + new Date(after.timeOrigin).toISOString() + ".");
} catch (error) {
  fail("background.mjs: " + error.message);
}
