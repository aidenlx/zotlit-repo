import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import type { Finger } from "./gestures.ts";
import { flickFingers, flickThenPinch, pinchFingers } from "./gestures.ts";
import type { MemorySample } from "./memory.ts";
import { epochMs, parseAndroidSample, parseIosSample } from "./memory.ts";
import type { MemoryMonitor, Stage } from "./stage.ts";

interface Phone {
  readonly device: { readonly platform: "ios" | "android"; serial: string };
  vault(): Promise<void>;
  install(...folders: string[]): Promise<void>;
  put(local: string, pathInVault: string): Promise<void>;
  relaunch(): Promise<void>;
  until(code: string): Promise<unknown>;
  eval<T>(code: string): Promise<T>;
  touch(...fingers: readonly Finger[]): Promise<void>;
}

const LIVE = ".agents/skills/obsidian-debug-mobile/scripts/live.mjs";
const READY =
  "app.vault.getName() === 'ZotLitTest' && app.workspace.layoutReady && !!app.plugins.manifests['zotlit-reader']";
/** live.mjs refuses a stroke near the lower edge, and the native bar of Obsidian takes the touches there. */
const EDGE = { top: 20, bottom: 50, nativeBar: 110 };
/** iOS takes five contacts in one call. */
const IOS_STROKES = 5;
/** Up to 4000 px each on an iPad: a scroll up must see where it is before it can reach the top. */
const IOS_STROKES_UP = 2;
/** The put of a plugin saves the list of enabled plugins after its answer. */
const SAVE_MS = 3000;
const FIRST_SAMPLE_MS = 60_000;

const IOS_MONITOR = [
  "mise",
  ..."x uv@0.13.13 -- uv run --no-project --with pymobiledevice3==11.54.0 pymobiledevice3 developer dvt sysmon process monitor threshold 0 --userspace --key name --key pid --key physFootprint --duration 900000".split(
    " ",
  ),
];
const ANDROID_MONITOR =
  "for second in $(seq 900); do for p in $(ps -A -o PID,NAME | grep -E 'com.google.android.webview:sandboxed_process|md.obsidian$' | awk '{print $1}'); do echo \"$p $(cat /proc/$p/cmdline 2>/dev/null | tr '\\0' ' ' | cut -c1-60) $(dumpsys meminfo $p | grep 'TOTAL PSS')\"; done; sleep 1; done";

async function watchMemory({ device }: Phone): Promise<MemoryMonitor> {
  const android = device.platform === "android";
  const [command, ...args] = android
    ? ["adb", "-s", device.serial, "shell", ANDROID_MONITOR]
    : IOS_MONITOR;
  const child = spawn(command!, args, {
    stdio: ["ignore", "pipe", "ignore"],
    detached: true,
  });
  const samples: MemorySample[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const at = epochMs();
    const sample = android
      ? parseAndroidSample(at, line)
      : parseIosSample(at, line);
    if (sample) samples.push(sample);
  });
  const monitor = {
    samples,
    [Symbol.dispose]() {
      if (child.exitCode === null && child.signalCode === null)
        process.kill(-child.pid!, "SIGTERM");
    },
  };
  for (
    const end = performance.now() + FIRST_SAMPLE_MS;
    samples.length === 0;
    await delay(250)
  )
    if (performance.now() > end) {
      monitor[Symbol.dispose]();
      throw new Error("the device gave no memory sample in 60 s");
    }
  return monitor;
}

export async function phoneStage(
  root: string,
  papers: readonly string[],
): Promise<Stage> {
  const live = (await import(pathToFileURL(join(root, LIVE)).href)) as {
    connect(): Promise<Phone>;
  };
  const phone = await live.connect();
  const android = phone.device.platform === "android";
  await phone.relaunch();
  await phone.vault();
  for (const paper of papers)
    await phone.put(paper, paper.slice(paper.lastIndexOf("/") + 1));

  return {
    async load({ folder }) {
      await phone.install(
        join(folder, "zotlit-reader-pack"),
        join(folder, "zotlit-reader"),
      );
      await delay(SAVE_MS);
      await phone.relaunch();
      await phone.until(READY);
      // On an iPad, the new process can start with the old list of enabled plugins.
      await phone.eval(
        "(async () => { if (!app.plugins.plugins['zotlit-reader']) await app.plugins.enablePlugin('zotlit-reader'); return true; })()",
      );
      await phone.until("!!app.plugins.plugins['zotlit-reader']");
    },
    version: () =>
      phone.eval(
        "(async () => { const { model, osVersion, webViewVersion } = await window.Capacitor.Plugins.Device.getInfo(); return { model, os: osVersion, webView: webViewVersion }; })()",
      ),
    eval: (code) => phone.eval(code),
    async touchable([left, top, right, bottom]) {
      const bars = await phone.eval<boolean>(
        "app.nativeChrome?.isShown?.() ?? false",
      );
      return [
        left,
        top + EDGE.top,
        right,
        bottom - (bars ? EDGE.nativeBar : EDGE.bottom),
      ];
    },
    pinch: (at, span) => phone.touch(...pinchFingers(at, span)),
    // A fling of Android goes farther with each stroke, so each one up is sent alone there.
    strokes: { 1: IOS_STROKES, [-1]: android ? 1 : IOS_STROKES_UP },
    flick: (at, height, move) => phone.touch(...flickFingers(at, height, move)),
    flickThenPinch: (at, height, span) =>
      phone.touch(...flickThenPinch(at, height, span)),
    hasGpuProcess: !android,
    watchMemory: () => watchMemory(phone),
  };
}
