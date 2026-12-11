#!/usr/bin/env node
import { adb, APP, appPid, cli, heldDevice, ping, pymobiledevice3, waitForPage } from "./phone.mjs";

cli({
  usage: "relaunch.mjs",
  positionals: [0, 0],
  help: `
Ends Obsidian on the held phone and starts it again: a new process and a new
page, which reopens the last vault. Everything that lived in the page is gone.
Use it for a fresh process before a start-up sample, a memory sample or a timed
run. To leave and return with the page kept, run background.mjs.
Run it inside pnpm device-slot run --device pixel|iphone.

  Android: am force-stop, then am start -W.
  iPhone:  pymobiledevice3 developer dvt launch --kill-existing.

The phone must be unlocked. It waits up to 90 s for the new page.`,
  exits: {
    0: "a new page answers",
    1: "a step failed (the message says what to do)",
  },
});

async function startObsidianAgain(device) {
  if (device.platform === "android") {
    await adb(device, ["shell", "am force-stop " + APP]);
    await adb(device, ["shell", "am start -W -n " + APP + "/.MainActivity"]);
  } else {
    await pymobiledevice3(device, ["developer", "dvt", "launch", "--userspace", "--kill-existing", APP]);
  }
}

const device = await heldDevice();
const before = await ping(device, 20).catch(() => null);
const pid = await appPid(device);
await startObsidianAgain(device);
const after = await waitForPage(device, (state) => state.visibility === "visible" && (!before || Math.abs(state.timeOrigin - before.timeOrigin) > 1000), 90);
console.log("Obsidian started again: pid " + pid + " -> " + (await appPid(device)) + ", vault " + after.vault + ", page loaded " + new Date(after.timeOrigin).toISOString() + ".");
