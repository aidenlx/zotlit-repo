import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { RdpSession } from "@zotlit/scripts/zotero-rdp";
import { openRdpSession } from "@zotlit/scripts/zotero-rdp";

import type { Loc, SnapshotRow } from "./locator.ts";
import { WalkError, locate, showLoc } from "./locator.ts";
import type { Acted } from "./walk.ts";
import type {
  ZoteroFieldState,
  ZoteroFocus,
  ZoteroLocFacts,
  ZoteroWindowInfo,
} from "./zotero-locator.ts";
import { ZOTERO_LOCATOR_SOURCE } from "./zotero-locator.ts";

const WAIT_MS = 5000;
const SETTLE_MS = 250;
const STILL_MS = 200;

let configuredPort: number | null | undefined;
let lastWindow: ZoteroWindowInfo | undefined;
let lastWindowKeys: string[] | undefined;

export function configureZoteroPort(port: number | null): void {
  configuredPort = port;
  lastWindow = undefined;
  lastWindowKeys = undefined;
}

async function resolveZoteroPort(): Promise<number> {
  if (typeof configuredPort === "number") return configuredPort;
  throw new ZoteroUnpairedError();
}

class ZoteroUnpairedError extends Error {
  constructor() {
    super(
      "Zotero is only available in a paired walk: run mise run walk start --paired.",
    );
  }
}

function packetError(packet: Record<string, unknown>): string | null {
  if (packet.exception || packet.exceptionMessage)
    return `Zotero threw: ${
      typeof packet.exceptionMessage === "string"
        ? packet.exceptionMessage
        : JSON.stringify(packet.exception)
    }`;
  if (typeof packet.result === "string" && packet.result.startsWith("ERR:"))
    return `Zotero threw: ${packet.result.slice("ERR:".length)}`;
  return null;
}

async function evalJson<T>(
  session: Pick<RdpSession, "evaluate">,
  expression: string,
): Promise<T> {
  const packet = await session.evaluate(expression);
  const failure = packetError(packet);
  if (failure) throw new Error(failure);
  const result = packet.result;
  if (typeof result !== "string")
    throw new Error(
      `Zotero returned no text result: ${JSON.stringify(result).slice(0, 300)}`,
    );
  return JSON.parse(result) as T;
}

async function evalAsyncOk(
  session: Pick<RdpSession, "evaluateAsync">,
  expression: string,
): Promise<void> {
  const packet = await session.evaluateAsync(expression);
  const failure = packetError(packet);
  if (failure) throw new Error(failure);
  if (typeof packet.result !== "string")
    throw new Error(
      `Zotero returned no text result: ${JSON.stringify(packet.result).slice(0, 300)}`,
    );
}

async function installLocator(
  session: Pick<RdpSession, "evaluate">,
): Promise<void> {
  const packet = await session.evaluate(ZOTERO_LOCATOR_SOURCE);
  const failure = packetError(packet);
  if (failure) throw new Error(failure);
}

async function evalToFile<T>(
  session: Pick<RdpSession, "evaluateAsync">,
  body: string,
): Promise<T> {
  const path = join(
    tmpdir(),
    `zotlit-walk-zotero-${process.pid}-${randomUUID()}.json`,
  );
  try {
    const expression = `(async () => {
      const value = await (${body});
      await IOUtils.write(${JSON.stringify(path)}, new TextEncoder().encode(JSON.stringify(value)));
      return "ok";
    })()`;
    await evalAsyncOk(session, expression);
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } finally {
    rmSync(path, { force: true });
  }
}

async function probe(
  session: Pick<RdpSession, "evaluate">,
  loc: Loc,
): Promise<ZoteroLocFacts> {
  return await evalJson<ZoteroLocFacts>(
    session,
    `JSON.stringify(__walkZoteroLocator.probe(${JSON.stringify(loc)}))`,
  );
}

async function openLocator(port: number): Promise<RdpSession> {
  const session = await openRdpSession(port);
  try {
    await installLocator(session);
    return session;
  } catch (error) {
    session[Symbol.dispose]();
    throw error;
  }
}

async function focusZotero(
  port: number,
  preferred?: ZoteroWindowInfo | null,
  known?: readonly string[] | null,
): Promise<ZoteroFocus> {
  const session = await openLocator(port);
  try {
    return await evalJson<ZoteroFocus>(
      session,
      `JSON.stringify(__walkZoteroLocator.focus(${JSON.stringify(preferred ?? null)}, ${JSON.stringify(known ?? null)}))`,
    );
  } finally {
    session[Symbol.dispose]();
  }
}

async function inputTextZotero(
  port: number,
  {
    preferred,
    text,
    known,
  }: {
    preferred: ZoteroWindowInfo | null;
    text: string;
    known?: readonly string[] | null;
  },
): Promise<ZoteroFocus> {
  const session = await openLocator(port);
  try {
    return await evalJson<ZoteroFocus>(
      session,
      `JSON.stringify(__walkZoteroLocator.inputText(${JSON.stringify(preferred)}, ${JSON.stringify(text)}, ${JSON.stringify(known ?? null)}))`,
    );
  } finally {
    session[Symbol.dispose]();
  }
}

export interface X11Window {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function pickX11Window(
  windows: readonly X11Window[],
  target: Pick<
    ZoteroWindowInfo,
    "title" | "screenX" | "screenY" | "outerWidth" | "outerHeight"
  >,
): X11Window | undefined {
  const sameTitle = (window: X11Window) => window.name === target.title;
  const sameGeometry = (window: X11Window) =>
    window.x === Math.round(target.screenX) &&
    window.y === Math.round(target.screenY) &&
    window.width === Math.round(target.outerWidth) &&
    window.height === Math.round(target.outerHeight);
  const scored = windows
    .map((window) => {
      let score = 0;
      if (sameTitle(window)) score += 2;
      if (sameGeometry(window)) score += 4;
      if (windows.length === 1 && score === 0) score += 1;
      return { window, score };
    })
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score);
  return scored[0]?.window;
}

function x11Windows(pid: number): X11Window[] {
  const result = spawnSync(
    "xdotool",
    ["search", "--onlyvisible", "--pid", String(pid)],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return [];
  const ids = result.stdout.split(/\s+/).filter(Boolean);
  return ids.flatMap((id) => {
    try {
      const name = execFileSync("xdotool", ["getwindowname", id], {
        encoding: "utf8",
      }).trim();
      const geometry = execFileSync(
        "xdotool",
        ["getwindowgeometry", "--shell", id],
        { encoding: "utf8" },
      );
      const values = Object.fromEntries(
        geometry
          .trim()
          .split("\n")
          .map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)];
          }),
      ) as Record<string, string>;
      return [
        {
          id,
          name,
          x: Number(values.X),
          y: Number(values.Y),
          width: Number(values.WIDTH),
          height: Number(values.HEIGHT),
        },
      ];
    } catch {
      return [];
    }
  });
}

async function raiseZoteroWindow(info: ZoteroWindowInfo): Promise<void> {
  const match = pickX11Window(x11Windows(info.pid), info);
  if (!match)
    throw new Error(
      `No X11 window for Zotero window "${info.title}" (pid ${info.pid})`,
    );
  const result = spawnSync(
    "herbstclient",
    ["jumpto", `0x${Number(match.id).toString(16)}`],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      `herbstclient could not raise ${info.title}: ${result.stderr.trim()}`,
    );
  await delay(150);
}

function runXdotool(args: string[], input?: string): void {
  const result = spawnSync("xdotool", args, { encoding: "utf8", input });
  if (result.status !== 0)
    throw new Error(
      `xdotool ${args.join(" ")} failed: ${result.stderr.trim()}`,
    );
}

async function clickAt(
  at: { x: number; y: number },
  {
    button = "left",
    clicks = 1,
  }: { button?: "left" | "right"; clicks?: number } = {},
): Promise<void> {
  runXdotool(["mousemove", "--sync", String(at.x), String(at.y)]);
  await delay(30);
  const buttonNumber = button === "right" ? "3" : "1";
  if (clicks === 1) runXdotool(["click", buttonNumber]);
  else
    runXdotool([
      "click",
      "--repeat",
      String(clicks),
      "--delay",
      "100",
      buttonNumber,
    ]);
  await delay(SETTLE_MS);
}

const MODIFIERS: Record<string, string> = {
  Alt: "alt",
  Ctrl: "ctrl",
  Control: "ctrl",
  Mod: "ctrl",
  Meta: "super",
  Shift: "shift",
};

const KEYS: Record<string, string> = {
  Enter: "Return",
  Return: "Return",
  Escape: "Escape",
  Esc: "Escape",
  Tab: "Tab",
  Backspace: "BackSpace",
  Delete: "Delete",
  Space: "space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Up: "Up",
  Down: "Down",
  Left: "Left",
  Right: "Right",
  Home: "Home",
  End: "End",
  PageUp: "Prior",
  PageDown: "Next",
};

export function xdotoolChord(chord: string): string {
  const parts = chord.split("+");
  const name = parts.pop()!;
  const modifiers = parts.map((part) => {
    const modifier = MODIFIERS[part];
    if (modifier === undefined)
      throw new Error(`Unknown modifier ${part} in ${chord}`);
    return modifier;
  });
  const key = KEYS[name] ?? (name.length === 1 ? name : undefined);
  if (key === undefined) throw new Error(`Unknown key ${name} in ${chord}`);
  return [...modifiers, key].join("+");
}

async function resolveTarget(
  loc: Loc,
  timeout = WAIT_MS,
): Promise<{
  port: number;
  facts: ZoteroLocFacts;
  at: { x: number; y: number };
}> {
  const port = await resolveZoteroPort();
  const session = await openLocator(port);
  try {
    const end = performance.now() + timeout;
    let last: { x: number; y: number } | undefined;
    for (;;) {
      const facts = await probe(session, loc);
      try {
        const at = locate(loc, facts);
        // The probe scrolls the target into view. In a long menu the scroll shows or
        // hides an arrow, which moves the items a moment later.
        if (last?.x === at.x && last.y === at.y) return { port, facts, at };
        last = at;
        if (performance.now() > end)
          throw new Error(`${showLoc(loc)} does not stop moving`);
      } catch (error) {
        if (performance.now() > end) throw error;
      }
      await delay(STILL_MS);
    }
  } finally {
    session[Symbol.dispose]();
  }
}

function acted(vaultId: string): Acted {
  return {
    shot: () => zoteroScreenshot(vaultId),
  };
}

const PASSWORD_TYPE_ERROR =
  "The focused Zotero field is a password field, so the step line, the caption and the report would show its value. Type a value that is not a secret.";
const PASSWORD_PRESS_ERROR =
  "The focused Zotero field is a password field, so a key could enter text and the step line would show it. Click outside the field first.";
const UNREADABLE_TYPE_ERROR =
  "Could not read the focused Zotero field, so refusing to type.";
const UNREADABLE_PRESS_ERROR =
  "Could not read the focused Zotero field, so refusing to press a key.";

function takesTextError(
  field: ZoteroFieldState,
  window: ZoteroWindowInfo,
): string {
  return `The focused Zotero element ${field.element} in the window "${window.title}" does not take text. Click a text field first.`;
}

function containsTextError(
  field: ZoteroFieldState,
  window: ZoteroWindowInfo,
): string {
  return `The focused Zotero element ${field.element} in the window "${window.title}" did not receive the text.`;
}

async function raiseFocused(
  port: number,
  preferred?: ZoteroWindowInfo | null,
  known?: readonly string[] | null,
): Promise<ZoteroFocus> {
  const focused = await focusZotero(port, preferred, known);
  await raiseZoteroWindow(focused.window);
  lastWindow = focused.window;
  lastWindowKeys = focused.windows ?? lastWindowKeys;
  return focused;
}

export async function zoteroClick(vaultId: string, loc: Loc): Promise<Acted> {
  return await zoteroMouse(vaultId, loc, { button: "left", clicks: 1 });
}

export async function zoteroDoubleClick(
  vaultId: string,
  loc: Loc,
): Promise<Acted> {
  return await zoteroMouse(vaultId, loc, { button: "left", clicks: 2 });
}

export async function zoteroRightClick(
  vaultId: string,
  loc: Loc,
): Promise<Acted> {
  return await zoteroMouse(vaultId, loc, { button: "right", clicks: 1 });
}

async function zoteroMouse(
  vaultId: string,
  loc: Loc,
  options: { button?: "left" | "right"; clicks?: number },
): Promise<Acted> {
  const { facts, at } = await resolveTarget(loc);
  const info = facts.target!.window;
  lastWindow = info;
  lastWindowKeys = facts.windows ?? lastWindowKeys;
  await raiseZoteroWindow(info);
  await clickAt(at, options);
  return acted(vaultId);
}

export async function zoteroType(
  vaultId: string,
  text: string,
): Promise<Acted> {
  if (/[\n\r]/.test(text))
    throw new Error(
      "zotero type takes one line of text: use zotero press Enter for a new line.",
    );
  const port = await resolveZoteroPort();
  const focused = await focusZotero(
    port,
    lastWindow ?? null,
    lastWindowKeys ?? null,
  );
  if (!focused.field.readable) throw new Error(UNREADABLE_TYPE_ERROR);
  if (focused.field.password) throw new Error(PASSWORD_TYPE_ERROR);
  if (!focused.field.takesText)
    throw new Error(takesTextError(focused.field, focused.window));
  await raiseZoteroWindow(focused.window);
  const result = await inputTextZotero(port, {
    preferred: focused.window,
    text,
    known: lastWindowKeys ?? null,
  });
  if (!result.field.readable) throw new Error(UNREADABLE_TYPE_ERROR);
  if (result.field.password) throw new Error(PASSWORD_TYPE_ERROR);
  if (!result.field.takesText)
    throw new Error(takesTextError(result.field, result.window));
  if (!result.committed)
    throw new Error("Zotero did not accept the text into the focused field.");
  if (!result.contains)
    throw new Error(containsTextError(result.field, result.window));
  lastWindow = result.window;
  lastWindowKeys = result.windows ?? lastWindowKeys;
  await delay(SETTLE_MS);
  return acted(vaultId);
}

export async function zoteroPress(
  vaultId: string,
  chord: string,
): Promise<Acted> {
  const port = await resolveZoteroPort();
  const focused = await focusZotero(
    port,
    lastWindow ?? null,
    lastWindowKeys ?? null,
  );
  if (!focused.field.readable) throw new Error(UNREADABLE_PRESS_ERROR);
  if (focused.field.password) throw new Error(PASSWORD_PRESS_ERROR);
  await raiseZoteroWindow(focused.window);
  runXdotool(["key", "--clearmodifiers", xdotoolChord(chord)]);
  lastWindow = focused.window;
  lastWindowKeys = focused.windows ?? lastWindowKeys;
  await delay(SETTLE_MS);
  return acted(vaultId);
}

export async function zoteroSees(
  vaultId: string,
  loc: Loc,
  timeout = WAIT_MS,
): Promise<Acted> {
  const port = await resolveZoteroPort();
  const session = await openLocator(port);
  let found: ZoteroLocFacts;
  try {
    const end = performance.now() + timeout;
    for (;;) {
      const facts = await probe(session, loc);
      if (facts.target) {
        found = facts;
        break;
      }
      if (performance.now() > end)
        throw new WalkError(
          facts.matched === 0 ? "missing" : "hidden",
          `${
            (facts.matched === 0 ? "Missing: " : "Not visible: ") + showLoc(loc)
          } (waited ${timeout} ms${
            facts.near === undefined
              ? ""
              : `; one is named "${facts.near}": an accessible name has a space between the texts of its child elements`
          })`,
        );
      await delay(100);
    }
  } finally {
    session[Symbol.dispose]();
  }
  lastWindow = found.target!.window;
  lastWindowKeys = found.windows ?? lastWindowKeys;
  await raiseZoteroWindow(lastWindow);
  await delay(SETTLE_MS);
  return acted(vaultId);
}

export async function zoteroGone(
  vaultId: string,
  loc: Loc,
  timeout = WAIT_MS,
): Promise<Acted> {
  const port = await resolveZoteroPort();
  const session = await openLocator(port);
  let lastTarget: ZoteroWindowInfo | undefined;
  try {
    const end = performance.now() + timeout;
    for (;;) {
      const facts = await probe(session, loc);
      if (facts.target) {
        lastTarget = facts.target.window;
      } else {
        break;
      }
      if (performance.now() > end)
        throw new Error(
          `Still visible: ${showLoc(loc)} (${facts.target.element})`,
        );
      await delay(100);
    }
  } finally {
    session[Symbol.dispose]();
  }
  await raiseFocused(
    port,
    lastTarget ?? lastWindow ?? null,
    lastWindowKeys ?? null,
  );
  await delay(SETTLE_MS);
  return acted(vaultId);
}

export async function zoteroSnapshot(
  _vaultId: string,
  within?: string,
): Promise<{ window: string; rows: SnapshotRow[] }[]> {
  const port = await resolveZoteroPort();
  const session = await openLocator(port);
  try {
    return await evalToFile<{ window: string; rows: SnapshotRow[] }[]>(
      session,
      `__walkZoteroLocator.snapshot(${
        within === undefined ? "undefined" : JSON.stringify(within)
      })`,
    );
  } finally {
    session[Symbol.dispose]();
  }
}

export async function zoteroScreenshot(
  _vaultId: string,
  { raise = false }: { raise?: boolean } = {},
): Promise<Buffer> {
  if (raise) {
    const port = await resolveZoteroPort();
    const focused = await focusZotero(port, null);
    await raiseZoteroWindow(focused.window);
  }
  const path = join(
    tmpdir(),
    `zotlit-walk-shot-${process.pid}-${randomUUID()}.png`,
  );
  try {
    const result = spawnSync("scrot", ["-o", path], { encoding: "utf8" });
    if (result.status !== 0)
      throw new Error(
        `scrot could not capture the display: ${result.stderr.trim()}`,
      );
    return readFileSync(path);
  } finally {
    rmSync(path, { force: true });
  }
}
