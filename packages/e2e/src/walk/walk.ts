import { setTimeout as delay } from "node:timers/promises";

import type { CdpSession, ObsidianWindow } from "@zotlit/scripts/obsidian-cdp";
import {
  listObsidianWindows,
  openCdpSession,
} from "@zotlit/scripts/obsidian-cdp";

import type { Loc, LocFacts, SnapshotRow } from "./locator.ts";
import { LOCATOR_SOURCE, WalkError, locate, showLoc } from "./locator.ts";

import { reloadWindow } from "#window-reload.ts";

const WAIT_MS = 5000;
const SETTLE_MS = 150;

export interface Acted {
  window?: ObsidianWindow;
  shot?: () => Promise<Buffer>;
}

let cdpPort: (() => Promise<number>) | undefined;

export function useCdpPort(resolvePort: (() => Promise<number>) | undefined) {
  cdpPort = resolvePort;
}

async function currentPort(): Promise<number | undefined> {
  return cdpPort === undefined ? undefined : await cdpPort();
}

export async function evaluate<T>(
  session: Pick<CdpSession, "send">,
  expression: string,
): Promise<T> {
  const reply = (await session.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as {
    result: { value?: T };
    exceptionDetails?: { exception?: { description?: string }; text: string };
  };
  if (reply.exceptionDetails)
    throw new Error(
      reply.exceptionDetails.exception?.description ??
        reply.exceptionDetails.text,
    );
  return reply.result.value as T;
}

export async function vaultWindows(vaultId: string): Promise<ObsidianWindow[]> {
  const windows = (await listObsidianWindows(await currentPort())).filter(
    (w) => w.vault === vaultId && w.kind !== "silent",
  );
  if (!windows.some((w) => w.kind === "main"))
    throw new Error(`No Obsidian window of vault ${vaultId}`);
  return windows.toSorted(
    (a, b) => Number(a.kind === "main") - Number(b.kind === "main"),
  );
}

async function mainWindow(vaultId: string): Promise<ObsidianWindow> {
  return (await vaultWindows(vaultId)).find((w) => w.kind === "main")!;
}

export async function inWindow<T>(
  window: ObsidianWindow,
  use: (session: CdpSession) => Promise<T>,
): Promise<T> {
  using session = await openCdpSession(window.webSocketDebuggerUrl);
  await evaluate(session, LOCATOR_SOURCE);
  return await use(session);
}

async function probeAll(vaultId: string, loc: Loc) {
  let best: { window: ObsidianWindow; facts: LocFacts } | undefined;
  for (const window of await vaultWindows(vaultId)) {
    const facts = await inWindow(window, (session) =>
      evaluate<LocFacts>(
        session,
        `__walkLocator.probe(${JSON.stringify(loc)})`,
      ),
    );
    if (facts.target && facts.target.covering === null)
      return { window, facts };
    if (!best || rank(facts) > rank(best.facts)) best = { window, facts };
  }
  return best!;
}

function rank(facts: LocFacts): number {
  if (facts.target) return 3;
  if (facts.visible > 0) return 2;
  return facts.matched > 0 ? 1 : 0;
}

export async function resolve(vaultId: string, loc: Loc, timeout = WAIT_MS) {
  const end = performance.now() + timeout;
  for (;;) {
    const { window, facts } = await probeAll(vaultId, loc);
    try {
      return { window, at: locate(loc, facts) };
    } catch (error) {
      if (performance.now() > end) throw error;
    }
    await delay(100);
  }
}

const MODIFIERS: Record<string, number> = {
  Alt: 1,
  Ctrl: 2,
  Control: 2,
  Mod: 2,
  Meta: 4,
  Shift: 8,
};

const KEYS: Record<string, { code: string; vk: number }> = {
  Enter: { code: "Enter", vk: 13 },
  Escape: { code: "Escape", vk: 27 },
  Tab: { code: "Tab", vk: 9 },
  Backspace: { code: "Backspace", vk: 8 },
  Delete: { code: "Delete", vk: 46 },
  Space: { code: "Space", vk: 32 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
};

export function parseChord(chord: string) {
  const parts = chord.split("+");
  const name = parts.pop()!;
  let modifiers = 0;
  for (const part of parts) {
    const bit = MODIFIERS[part];
    if (bit === undefined)
      throw new Error(`Unknown modifier ${part} in ${chord}`);
    modifiers |= bit;
  }
  const named = KEYS[name];
  if (named)
    return {
      key: name === "Space" ? " " : name,
      ...named,
      modifiers,
      text: name === "Space" && modifiers === 0 ? " " : undefined,
    };
  if (name.length !== 1) throw new Error(`Unknown key ${name} in ${chord}`);
  const upper = name.toUpperCase();
  const code = /[A-Z]/.test(upper)
    ? `Key${upper}`
    : /[0-9]/.test(name)
      ? `Digit${name}`
      : name;
  return {
    key: name,
    code,
    vk: upper.charCodeAt(0),
    modifiers,
    text: (modifiers & ~MODIFIERS.Shift!) === 0 ? name : undefined,
  };
}

async function mouse(
  session: CdpSession,
  at: { x: number; y: number },
  {
    button = "left",
    clicks = 1,
  }: { button?: "left" | "right"; clicks?: number } = {},
) {
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  for (let count = 1; count <= clicks; count++)
    for (const type of ["mousePressed", "mouseReleased"])
      await session.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button,
        buttons: type === "mousePressed" ? (button === "left" ? 1 : 2) : 0,
        clickCount: count,
      });
}

async function settle(): Promise<void> {
  await delay(SETTLE_MS);
}

export async function click(vaultId: string, loc: Loc): Promise<Acted> {
  const { window, at } = await resolve(vaultId, loc);
  await inWindow(window, (session) => mouse(session, at));
  await settle();
  return { window };
}

export async function doubleClick(vaultId: string, loc: Loc): Promise<Acted> {
  const { window, at } = await resolve(vaultId, loc);
  await inWindow(window, (session) => mouse(session, at, { clicks: 2 }));
  await settle();
  return { window };
}

export async function rightClick(vaultId: string, loc: Loc): Promise<Acted> {
  const { window, at } = await resolve(vaultId, loc);
  await inWindow(window, (session) => mouse(session, at, { button: "right" }));
  await settle();
  return { window };
}

export async function hover(vaultId: string, loc: Loc): Promise<Acted> {
  const { window, at } = await resolve(vaultId, loc);
  await inWindow(window, (session) =>
    session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }),
  );
  await settle();
  return { window };
}

async function sendKey(session: CdpSession, chord: string) {
  const { text, ...key } = parseChord(chord);
  const base = {
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.vk,
    nativeVirtualKeyCode: key.vk,
    modifiers: key.modifiers,
  };
  await session.send("Input.dispatchKeyEvent", {
    type: text === undefined ? "rawKeyDown" : "keyDown",
    ...base,
    ...(text === undefined ? {} : { text, unmodifiedText: text }),
  });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

export async function focusedWindow(vaultId: string): Promise<ObsidianWindow> {
  for (const window of await vaultWindows(vaultId))
    if (
      await inWindow(window, (session) =>
        evaluate<boolean>(session, "document.hasFocus()"),
      )
    )
      return window;
  return mainWindow(vaultId);
}

export async function press(vaultId: string, chord: string): Promise<Acted> {
  const window = await focusedWindow(vaultId);
  await inWindow(window, (session) => sendKey(session, chord));
  await settle();
  return { window };
}

export interface Secret {
  secret: string;
  value: string;
}

export function secret(name: string): Secret {
  const value = process.env[name];
  if (value === undefined)
    throw new Error(
      `Set ${name} in the environment of pnpm e2e; it passes only WALK_SECRET_* variables to a journey`,
    );
  return { secret: name, value };
}

const MASK_FOCUSED = `(() => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement) el.type = "password";
  el?.style?.setProperty("-webkit-text-security", "disc");
  return true;
})()`;
const FOCUSED_HIDES_TEXT = `document.activeElement instanceof HTMLInputElement && document.activeElement.type === "password"`;
const FOCUSED_FIELD_PROBLEM = `(() => {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body || el === document.documentElement)
    return "No focused field: no editable control has focus. Click a field with fill or click first.";
  if (el instanceof HTMLInputElement) {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    if (el.disabled || el.readOnly)
      return "The focused field is not editable.";
    if (["button", "submit", "reset", "checkbox", "radio", "range", "file", "image", "hidden", "color"].includes(type))
      return "No focused field: the focused element is not a text field.";
    return null;
  }
  if (el instanceof HTMLTextAreaElement)
    return el.disabled || el.readOnly ? "The focused field is not editable." : null;
  if (el.isContentEditable) return null;
  return "No focused field: the focused element is not an editable field.";
})()`;

export async function insert(
  session: Pick<CdpSession, "send">,
  text: string | Secret,
) {
  const problem = await evaluate<string | null>(session, FOCUSED_FIELD_PROBLEM);
  if (problem) throw new Error(problem);
  if (
    typeof text === "string" &&
    (await evaluate<boolean>(session, FOCUSED_HIDES_TEXT))
  )
    throw new Error(
      "This field hides its text, so the step line, the caption and the report would show a secret. Put the value in a WALK_SECRET_<NAME> variable and use --secret WALK_SECRET_<NAME>.",
    );
  if (typeof text !== "string") await evaluate(session, MASK_FOCUSED);
  await session.send("Input.insertText", {
    text: typeof text === "string" ? text : text.value,
  });
}

export async function type(
  vaultId: string,
  text: string | Secret,
): Promise<Acted> {
  const window = await focusedWindow(vaultId);
  await inWindow(window, (session) => insert(session, text));
  await settle();
  return { window };
}

export async function fill(
  vaultId: string,
  loc: Loc,
  text: string | Secret,
): Promise<Acted> {
  const { window, at } = await resolve(vaultId, loc);
  await inWindow(window, async (session) => {
    await mouse(session, at);
    await sendKey(session, "Ctrl+a");
    await insert(session, text);
  });
  await settle();
  return { window };
}

export async function command(vaultId: string, id: string): Promise<Acted> {
  const window = await mainWindow(vaultId);
  const ran = await inWindow(window, (session) =>
    evaluate<boolean>(
      session,
      `app.commands.executeCommandById(${JSON.stringify(id)})`,
    ),
  );
  if (!ran) throw new Error(`Obsidian did not run the command ${id}`);
  await settle();
  return { window };
}

export async function open(vaultId: string, path: string): Promise<Acted> {
  const window = await mainWindow(vaultId);
  await inWindow(window, (session) =>
    evaluate(
      session,
      `(async () => { const f = app.vault.getFileByPath(${JSON.stringify(
        path,
      )}); if (!f) throw new Error("No file " + ${JSON.stringify(
        path,
      )}); await app.workspace.getLeaf("tab").openFile(f); return true; })()`,
    ),
  );
  await settle();
  return { window };
}

export async function reload(vaultId: string): Promise<Acted> {
  await reloadWindow(vaultId);
  return { window: await mainWindow(vaultId) };
}

export async function sees(
  vaultId: string,
  loc: Loc,
  timeout = WAIT_MS,
): Promise<Acted> {
  const end = performance.now() + timeout;
  for (;;) {
    const { window, facts } = await probeAll(vaultId, loc);
    if (facts.target) return { window };
    if (performance.now() > end)
      throw new WalkError(
        facts.matched === 0 ? "missing" : "hidden",
        `${
          (facts.matched === 0 ? "Missing: " : "Not visible: ") + showLoc(loc)
        } (waited ${timeout} ms${facts.near === undefined ? "" : `; one is named "${facts.near}": an accessible name has a space between the texts of its child elements`})`,
      );
    await delay(100);
  }
}

export async function gone(
  vaultId: string,
  loc: Loc,
  timeout = WAIT_MS,
): Promise<Acted> {
  const end = performance.now() + timeout;
  for (;;) {
    const { window, facts } = await probeAll(vaultId, loc);
    if (!facts.target) return { window };
    if (performance.now() > end)
      throw new Error(
        `Still visible: ${showLoc(loc)} (${facts.target.element})`,
      );
    await delay(100);
  }
}

export async function snapshot(
  vaultId: string,
  within?: string,
): Promise<{ window: string; rows: SnapshotRow[] }[]> {
  const out = [];
  for (const window of await vaultWindows(vaultId))
    out.push({
      window: `${window.kind} ${window.title}`,
      rows: await inWindow(window, (session) =>
        evaluate<SnapshotRow[]>(
          session,
          `__walkLocator.snapshot(${
            within === undefined ? "" : JSON.stringify(within)
          })`,
        ),
      ),
    });
  return out;
}

const WAIT_FOR_PAINT = `(async () => {
  const deadline = performance.now() + 1000;
  const frame = () => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const moving = () =>
    typeof document.getAnimations === "function" &&
    document.getAnimations().some(
      (animation) =>
        animation.playState === "running" || animation.playState === "pending",
    );
  while (performance.now() < deadline) {
    if (!moving()) {
      await frame();
      if (!moving()) return true;
      continue;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return false;
})()`;

export async function waitForPaint(window: ObsidianWindow): Promise<void> {
  await inWindow(window, (session) => evaluate(session, WAIT_FOR_PAINT));
}

function isActed(target: ObsidianWindow | Acted): target is Acted {
  return "shot" in target || "window" in target;
}

export async function screenshot(
  target: ObsidianWindow | Acted,
): Promise<Buffer> {
  if (isActed(target) && target.shot) return await target.shot();
  const window = isActed(target) ? target.window : target;
  if (!window) throw new Error("The step has no window for a screenshot");
  await waitForPaint(window);
  return inWindow(window, async (session) => {
    const { data } = (await session.send("Page.captureScreenshot", {
      format: "png",
    })) as {
      data: string;
    };
    return Buffer.from(data, "base64");
  });
}

export async function evalIn(
  vaultId: string,
  expression: string,
): Promise<unknown> {
  return inWindow(await mainWindow(vaultId), (session) =>
    evaluate(session, `(async () => (${expression}))()`),
  );
}

export {
  zoteroClick,
  zoteroDoubleClick,
  zoteroGone,
  zoteroPress,
  zoteroRightClick,
  zoteroScreenshot,
  zoteroSees,
  zoteroSnapshot,
  zoteroType,
} from "./zotero.ts";
export { raiseMainWindow } from "./focus.ts";
