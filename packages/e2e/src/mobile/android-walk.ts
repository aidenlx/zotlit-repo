import type { Loc } from "#walk/locator.ts";
import { setTimeout as delay } from "node:timers/promises";

import { adb, screencap } from "./android.ts";

import * as desktop from "#walk/walk.ts";

export * from "#walk/walk.ts";

export interface ScreenMetrics {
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

export async function click(vaultId: string, loc: Loc): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
  // Hold the same point briefly so the tap is visible in the 10 fps recording.
  await adb([
    "shell",
    "input",
    "swipe",
    String(x),
    String(y),
    String(x),
    String(y),
    "200",
  ]);
  await delay(150);
  return { window };
}

export async function rightClick(
  vaultId: string,
  loc: Loc,
): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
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
  await delay(150);
  return { window };
}

export async function doubleClick(
  _vaultId: string,
  _loc: Loc,
): Promise<desktop.Acted> {
  throw new Error(
    "dblclick has no meaning on Android: tap twice, or use two click steps",
  );
}

export async function hover(
  _vaultId: string,
  _loc: Loc,
): Promise<desktop.Acted> {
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

export async function fill(
  vaultId: string,
  loc: Loc,
  text: string | desktop.Secret,
): Promise<desktop.Acted> {
  const { window, x, y } = await tapPoint(vaultId, loc);
  await adb(["shell", "input", "tap", String(x), String(y)]);
  await delay(150);
  await desktop.inWindow(window, async (session) => {
    await desktop.evaluate(session, SELECT_FOCUSED);
    await desktop.insert(session, text);
  });
  await delay(150);
  return { window };
}

export async function reload(vaultId: string): Promise<desktop.Acted> {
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

export async function screenshot(
  _target?: Parameters<typeof desktop.screenshot>[0],
): Promise<Buffer> {
  return await screencap();
}
