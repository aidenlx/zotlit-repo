import type { Loc } from "#walk/locator.ts";
import type { Request, WalkDriver } from "#walk/session.ts";
import { setTimeout as delay } from "node:timers/promises";

import { adb, screencap, topActivity, waitForDevice } from "./android.ts";
import { recordTap } from "./walk-recording.ts";

import * as desktop from "#walk/walk.ts";

const OBSIDIAN_ACTIVITY = "md.obsidian/.MainActivity";

interface ScreenMetrics {
  devicePixelRatio: number;
  offsetX: number;
  offsetY: number;
}

export function devicePoint(
  at: { x: number; y: number },
  metrics: ScreenMetrics,
): { x: number; y: number } {
  return {
    x: Math.round(at.x * metrics.devicePixelRatio + metrics.offsetX),
    y: Math.round(at.y * metrics.devicePixelRatio + metrics.offsetY),
  };
}

const METRICS = `(() => {
  const dpr = window.devicePixelRatio || 1;
  return {
    devicePixelRatio: dpr,
    offsetX: Math.round((window.screenX || 0) * dpr),
    offsetY: Math.round((window.screenY || 0) * dpr),
  };
})()`;

async function tapPoint(vaultId: string, loc: Loc) {
  const { window, at } = await desktop.resolve(vaultId, loc);
  const metrics = await desktop.inWindow(window, (session) =>
    desktop.evaluate<ScreenMetrics>(session, METRICS),
  );
  const point = devicePoint(at, metrics);
  return { window, ...point };
}

function appName(activity: string): string {
  const pkg = activity.split("/")[0] ?? "";
  if (pkg === "com.android.chrome") return "Chrome";
  if (pkg === "com.android.settings") return "Settings";
  if (pkg === "md.obsidian") return "Obsidian";
  return pkg === "" ? "no app" : pkg;
}

async function assertObsidianFront(): Promise<void> {
  const top = await topActivity();
  if (top === OBSIDIAN_ACTIVITY) return;
  throw new Error(
    `The app in front is ${appName(top)} (${top || "no resumed activity"}), not Obsidian. Run mise run walk press Back to go back to Obsidian, then try again.`,
  );
}

// The page draws no frame while another app covers it, so a timer ends the wait.
const WAIT_FOR_PAINT = `new Promise((resolve) => {
  setTimeout(resolve, 1000);
  const frame = (still) => requestAnimationFrame(() => {
    const moving = document.getAnimations().some(
      (animation) => animation.playState === "running" || animation.pending,
    );
    if (moving) frame(0);
    else if (still < 2) frame(still + 1);
    else resolve();
  });
  frame(0);
})`;

async function mainWindowIfAny(vaultId: string) {
  try {
    return (await desktop.vaultWindows(vaultId)).find(
      (window) => window.kind === "main",
    );
  } catch {
    return undefined;
  }
}

async function click(vaultId: string, loc: Loc): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
  recordTap(x, y, 400);
  await adb(["shell", "input", "tap", String(x), String(y)]);
  await delay(500);
  return { window };
}

async function rightClick(vaultId: string, loc: Loc): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
  recordTap(x, y, 800);
  await adb([
    "shell",
    "input",
    "swipe",
    String(x),
    String(y),
    String(x),
    String(y),
    "800",
  ]);
  await delay(250);
  return { window };
}

async function doubleClick(): Promise<desktop.Acted> {
  throw new Error(
    "dblclick has no meaning on Android: tap twice, or use two click steps",
  );
}

async function hover(): Promise<desktop.Acted> {
  throw new Error(
    "hover has no meaning on Android: a phone has no hover pointer",
  );
}

const SELECT_FOCUSED = `(() => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.select();
    return true;
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }
  return false;
})()`;

async function fill(
  vaultId: string,
  loc: Loc,
  text: string | desktop.Secret,
): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
  recordTap(x, y, 400);
  await adb(["shell", "input", "tap", String(x), String(y)]);
  await delay(250);
  await desktop.inWindow(window, async (session) => {
    await desktop.evaluate(session, SELECT_FOCUSED);
    await desktop.insert(session, text);
  });
  await delay(150);
  return { window };
}

async function reload(vaultId: string): Promise<desktop.Acted> {
  const window = (await desktop.vaultWindows(vaultId)).find(
    (candidate) => candidate.kind === "main",
  )!;
  await desktop.inWindow(window, (session) =>
    desktop.evaluate(
      session,
      `(async () => {
        await app.workspace.requestSaveLayout.run();
        setTimeout(() => app.commands.executeCommandById("app:reload"));
        return true;
      })()`,
    ),
  );
  const until = performance.now() + 120_000;
  for (;;) {
    try {
      const state = await desktop.evalIn(
        vaultId,
        `({
          ready: app.workspace.layoutReady,
          loaded: (() => {
            const plugin = app.plugins.plugins.zotlit;
            return plugin?._loaded === true &&
              (!("services" in plugin) || !!plugin.services);
          })(),
        })`,
      );
      if (
        typeof state === "object" &&
        state !== null &&
        "ready" in state &&
        "loaded" in state &&
        state.ready === true &&
        state.loaded === true
      )
        return {
          window: (await desktop.vaultWindows(vaultId)).find(
            (candidate) => candidate.kind === "main",
          )!,
        };
    } catch {
      // The WebView page is between its old and new document; try again.
    }
    if (performance.now() > until)
      throw new Error(
        `The Obsidian page of ${vaultId} did not reload in 120 s`,
      );
    await delay(250);
  }
}

async function press(vaultId: string, chord: string): Promise<desktop.Acted> {
  if (chord.toLowerCase() !== "back") {
    return await desktop.press(vaultId, chord);
  }
  const inObsidian =
    (await topActivity().catch(() => "")) === OBSIDIAN_ACTIVITY;
  for (let attempt = 0; attempt < (inObsidian ? 1 : 3); attempt++) {
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await delay(500);
    const back = await waitForDevice(topActivity, {
      ready: (value) => value === OBSIDIAN_ACTIVITY,
      what: "Obsidian to come back after press Back",
      timeoutMs: 3_000,
    }).catch(() => "");
    if (back !== OBSIDIAN_ACTIVITY) continue;
    const window = await mainWindowIfAny(vaultId);
    return window ? { window } : {};
  }
  await adb(["shell", "am", "start", "-n", OBSIDIAN_ACTIVITY]);
  throw new Error(
    "press Back did not end in Obsidian, so it is not a step of this walk. Obsidian is open again.",
  );
}

async function screenshot(
  target?: Parameters<typeof desktop.screenshot>[0],
): Promise<Buffer> {
  const window =
    target === undefined ? undefined : "id" in target ? target : target.window;
  if (window && (await topActivity().catch(() => "")) === OBSIDIAN_ACTIVITY)
    await desktop
      .inWindow(window, (session) => desktop.evaluate(session, WAIT_FOR_PAINT))
      .catch(() => undefined);
  return await screencap();
}

async function prepare(request: Request): Promise<void> {
  if (
    request.verb === "ping" ||
    request.verb === "steps" ||
    request.verb === "stop" ||
    request.verb === "drop"
  )
    return;
  if (request.verb.startsWith("zotero")) return;
  if (request.verb === "press" && request.chord.toLowerCase() === "back")
    return;
  await assertObsidianFront();
}

export const androidWalk: WalkDriver = {
  ...desktop,
  click,
  rightClick,
  doubleClick,
  hover,
  fill,
  reload,
  press,
  screenshot,
  prepare,
};
