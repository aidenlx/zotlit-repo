import type { PageApp } from "#page-host.ts";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { regex } from "@zotlit/config/regex";
import {
  adb,
  androidEnv,
  androidHome,
  OBSIDIAN_PACKAGE,
  SERIAL,
} from "@zotlit/scripts/android-emulator";
import type { ScreenElement } from "@zotlit/scripts/android-screen";
import { middleOf, readAndroidScreen } from "@zotlit/scripts/android-screen";
import { QUERY_ALL_WINDOWS } from "@zotlit/scripts/obsidian-windows";
import {
  ANDROID_SCREEN_COMMAND,
  androidScreen,
} from "@zotlit/scripts/system-zones";

export { adb } from "@zotlit/scripts/android-emulator";

const execFileAsync = promisify(execFile);

export const ACCOUNT_ORIGIN = "http://localhost:8898";
export const API_ORIGIN = "http://127.0.0.1:8897";

export async function savedLogcat(): Promise<string> {
  return (await adb(["logcat", "-d", "-v", "time"])).replaceAll(
    regex("((?:obsidian|https?)://[^\\s?]*)\\?\\S*", "g"),
    "$1?(query removed)",
  );
}

export async function screencap(): Promise<Buffer> {
  const { stdout } = await execFileAsync(
    `${androidHome}/platform-tools/adb`,
    ["-s", SERIAL, "exec-out", "screencap", "-p"],
    {
      timeout: 20_000,
      env: androidEnv,
      encoding: "buffer",
      maxBuffer: 1 << 26,
    },
  );
  return stdout;
}

export async function screenshot(path: string): Promise<void> {
  await writeFile(path, await screencap());
}

async function activities(): Promise<string> {
  return adb(["shell", "dumpsys", "activity", "activities"]);
}

export async function topActivity(): Promise<string> {
  return (
    regex("topResumedActivity=.* (\\S+/\\S+) ").exec(await activities())?.[1] ??
    ""
  );
}

export async function focusedPackage(): Promise<string> {
  return androidScreen(await adb(["shell", ANDROID_SCREEN_COMMAND])).front;
}

export async function activityStack(): Promise<{
  top: string;
  history: string[];
}> {
  const dump = await activities();
  return {
    top: regex("topResumedActivity=.* (\\S+/\\S+) ").exec(dump)?.[1] ?? "",
    history: Array.from(
      dump.matchAll(
        regex(
          "\\* Hist {2}#\\d+: ActivityRecord\\{\\S+ \\S+ (\\S+/\\S+) ",
          "g",
        ),
      ),
      (match) => match[1]!,
    ),
  };
}

export async function activityStarts(): Promise<string[]> {
  const log = await adb(["logcat", "-d", "-s", "ActivityTaskManager:I"]);
  return log.split("\n").filter((line) => line.includes(" START u0 "));
}

export async function waitForDevice<T>(
  read: () => Promise<T>,
  {
    ready,
    what,
    timeoutMs = 20_000,
  }: { ready: (value: T) => boolean; what: string; timeoutMs?: number },
): Promise<T> {
  const until = Temporal.Now.instant().epochMilliseconds + timeoutMs;
  let last: unknown;
  while (Temporal.Now.instant().epochMilliseconds < until) {
    try {
      const value = await read();
      last = value;
      if (ready(value)) return value;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`${what}: ${JSON.stringify(last)}`);
}

export interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/** An adb reconnect of the emulator removes each adb forward and each adb reverse. */
export function adbLink(
  run: (args: readonly string[], timeoutMs?: number) => Promise<string> = adb,
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const forwards = new Map<string, number>();
  const reverses = new Set<string>();
  const reverse = async (port: string) => {
    await run(["reverse", `tcp:${port}`, `tcp:${port}`]);
    reverses.add(port);
  };
  const list = async (socket: string) => {
    let port = forwards.get(socket);
    if (port === undefined) {
      port = Number(
        (await run(["forward", "tcp:0", `localabstract:${socket}`])).trim(),
      );
      forwards.set(socket, port);
    }
    const response = await get(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(10_000),
    });
    return (await response.json()) as Target[];
  };
  const targets = async (socket: string): Promise<Target[]> => {
    const kept = forwards.has(socket);
    try {
      return await list(socket);
    } catch (error) {
      if (!kept || !(error instanceof TypeError)) throw error;
      forwards.delete(socket);
      await waitForDevice(() => run(["get-state"], 5_000), {
        ready: (state) => state.trim() === "device",
        what: "the emulator to be in adb again",
        timeoutMs: 30_000,
      });
      for (const port of reverses) await reverse(port);
      return list(socket);
    }
  };
  const port = async (socket: string): Promise<number> => {
    await targets(socket);
    const found = forwards.get(socket);
    if (found === undefined)
      throw new Error(`No adb forward to ${socket} was made`);
    return found;
  };
  return { reverse, targets, port };
}

const link = adbLink();

export async function reverse(port: number | string): Promise<void> {
  await link.reverse(String(port));
}

async function webViewSocket(): Promise<string> {
  const pid = (await adb(["shell", "pidof", OBSIDIAN_PACKAGE])).trim();
  if (pid === "") throw new Error("Obsidian is not running on the emulator");
  return `webview_devtools_remote_${pid}`;
}

export async function webViewPort(): Promise<number> {
  return await link.port(await webViewSocket());
}

async function evaluateIn(
  socket: string,
  urlPrefix: string,
  {
    expression,
    timeoutMs = 30_000,
  }: { expression: string; timeoutMs?: number },
): Promise<unknown> {
  const targets = await link.targets(socket);
  const target = targets.find(
    (candidate) =>
      candidate.type === "page" && candidate.url.startsWith(urlPrefix),
  );
  if (!target)
    throw new Error(
      `No page at ${urlPrefix}: ${JSON.stringify(targets.map(({ url }) => url))}`,
    );
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`The page at ${urlPrefix} did not answer`));
      }, timeoutMs);
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`The DevTools socket of ${urlPrefix} failed`));
      });
      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true, awaitPromise: true },
          }),
        );
      });
      ws.addEventListener("message", ({ data }) => {
        const reply = JSON.parse(String(data)) as {
          id?: number;
          result?: {
            result?: { value?: string };
            exceptionDetails?: {
              exception?: { description?: string };
              text?: string;
            };
          };
        };
        if (reply.id !== 1) return;
        clearTimeout(timer);
        const thrown = reply.result?.exceptionDetails;
        if (thrown)
          reject(
            new Error(thrown.exception?.description ?? thrown.text ?? "thrown"),
          );
        else
          resolve(
            reply.result?.result?.value === undefined
              ? undefined
              : JSON.parse(reply.result.result.value),
          );
      });
    });
  } finally {
    ws.close();
  }
}

function callbackExpression(
  callback: { toString(): string },
  context: string,
  args: unknown,
): string {
  return `(async()=>JSON.stringify(await (${callback.toString()})(${context},${JSON.stringify(args) ?? "undefined"})))()`;
}

interface PageContext {
  app: PageApp;
  /** On a phone, Obsidian 1.16 puts the settings and the sidebars in windows of their own, and a dialog or a notice in the active window. */
  all: (selector: string) => HTMLElement[];
}

const PAGE_CONTEXT = `{
  app: globalThis.app,
  all: ${QUERY_ALL_WINDOWS},
}`;

export async function inObsidian<A, R>(
  callback: (context: PageContext, args: A) => R | Promise<R>,
  args: A,
  timeoutMs?: number,
): Promise<R> {
  return (await evaluateIn(await webViewSocket(), "http://localhost/", {
    expression: callbackExpression(callback, PAGE_CONTEXT, args),
    timeoutMs,
  })) as R;
}

export interface MenuEntry {
  title: string;
  checked: boolean;
}

/** With its native interface, Obsidian shows a menu that is not in the page. */
export const nativeMenu = (): Promise<MenuEntry[] | null> =>
  inObsidian(({ app }) => {
    const open = Array.from(app.nativeChrome?.menus.menus.values() ?? []).at(
      -1,
    );
    if (!open) return null;
    return open.menu.items.flatMap(({ titleEl, checked }) =>
      titleEl
        ? [{ title: titleEl.textContent.trim(), checked: checked === true }]
        : [],
    );
  }, undefined);

export const openMenu = async (): Promise<MenuEntry[] | null> =>
  (await nativeMenu()) ??
  (await inObsidian(({ all }) => {
    const menu = all(".menu").at(-1);
    if (!menu) return null;
    return Array.from(
      menu.querySelectorAll<HTMLElement>(".menu-item"),
      (item) => ({
        title: item.querySelector(".menu-item-title")?.textContent.trim() ?? "",
        checked: item.classList.contains("mod-checked"),
      }),
    );
  }, undefined));

export const nativeElement = async (
  name: string,
): Promise<ScreenElement | undefined> =>
  (await readAndroidScreen(adb)).find(
    (element) => element.native && element.name === name,
  );

export async function tapElement(
  element: ScreenElement,
): Promise<{ x: number; y: number }> {
  const { x, y } = middleOf(element);
  await adb(["shell", "input", "tap", String(x), String(y)]);
  return { x, y };
}

export const runCommand = (id: string): Promise<boolean> =>
  waitForDevice(
    () =>
      inObsidian(({ app }, { id }) => app.commands.executeCommandById(id), {
        id,
      }),
    { ready: (ran) => ran, what: `the command ${id} to run` },
  );

const placeOf = (selector: string, text: string) =>
  inObsidian(
    ({ all }, { selector, text }) => {
      const target = all(selector).find(
        (candidate) =>
          candidate.offsetParent !== null &&
          candidate.textContent.includes(text),
      );
      if (!target) throw new Error(`No ${selector} shows ${text}`);
      const box = target.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        x: Math.round(x * devicePixelRatio),
        y: Math.round(y * devicePixelRatio),
        onTop: target.contains(target.ownerDocument.elementFromPoint(x, y)),
      };
    },
    { selector, text },
  );

export async function putInDownloads(
  name: string,
  text: string,
): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "zotlit-download-"));
  try {
    await writeFile(join(folder, name), text);
    await adb(["push", join(folder, name), `/sdcard/Download/${name}`]);
  } finally {
    await rm(folder, { recursive: true });
  }
  await adb([
    "shell",
    "content call --method scan_volume --uri content://media --arg external_primary",
  ]);
}

/** The quick switcher of Obsidian 1.16 rests below the screen before it slides in, so its place counts only on the screen. */
export async function tap(selector: string, text: string): Promise<void> {
  let last = "";
  const { x, y } = await waitForDevice(() => placeOf(selector, text), {
    ready: ({ x, y, onTop }) => {
      const before = last;
      last = `${x} ${y}`;
      return onTop && last === before;
    },
    what: `${selector} with ${text} to rest on the screen`,
  });
  await adb(["shell", "input", "tap", String(x), String(y)]);
}

export const devicePoint = async (x: number, y: number) => {
  const ratio = await inObsidian(() => devicePixelRatio, undefined);
  return [
    String(Math.round(x * ratio)),
    String(Math.round(y * ratio)),
  ] as const;
};

export const tapAt = async (x: number, y: number) => {
  await adb(["shell", "input", "tap", ...(await devicePoint(x, y))]);
};

interface TapProbe {
  zotlitTapProbe: {
    lifted: readonly [x: number, y: number] | null;
    listening: AbortController;
  };
}

const tapLandsWhereAimed = async () => {
  const [x, y] = await inObsidian(() => {
    const probe: TapProbe["zotlitTapProbe"] = {
      lifted: null,
      listening: new AbortController(),
    };
    const swallow = (event: Event) => {
      if (event instanceof PointerEvent && event.type === "pointerup")
        probe.lifted = [event.clientX, event.clientY];
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
    };
    for (const type of [
      "pointerdown",
      "pointerup",
      "touchstart",
      "touchend",
      "mousedown",
      "mouseup",
      "click",
    ])
      addEventListener(type, swallow, {
        capture: true,
        passive: false,
        signal: probe.listening.signal,
      });
    Object.assign(window, { zotlitTapProbe: probe });
    return [Math.round(innerWidth / 2), Math.round(innerHeight / 2)] as const;
  }, undefined);
  try {
    await tapAt(x, y);
    return await waitForDevice(
      () =>
        inObsidian(
          (_context, { x, y }) => {
            const { lifted } = (window as typeof window & TapProbe)
              .zotlitTapProbe;
            return (
              lifted !== null && Math.hypot(lifted[0] - x, lifted[1] - y) <= 2
            );
          },
          { x, y },
        ),
      {
        ready: (landed) => landed,
        what: "the probe tap to reach the page where it is aimed",
        timeoutMs: 2000,
      },
    );
  } finally {
    await inObsidian(() => {
      (window as typeof window & TapProbe).zotlitTapProbe.listening.abort();
    }, undefined);
  }
};

/** Android drops each tap while it animates a new screen size, also after the page has that size. */
export const tapsLand = () =>
  waitForDevice(tapLandsWhereAimed, {
    ready: (landed) => landed,
    what: "a tap to land where it is aimed after the screen size changed",
  });

/** Obsidian 1.16 shows a notice over the page, where `elementFromPoint` does not see it and it takes each tap. */
export const closeNotices = (): Promise<number> =>
  waitForDevice(
    () =>
      inObsidian(({ all }) => {
        const shown = all(".notice");
        for (const notice of shown) notice.click();
        return shown.length;
      }, undefined),
    { ready: (shown) => shown === 0, what: "the notices to close" },
  );

/** `getActiveFile` keeps the last file while a view with no file is open. */
export const activeFile = (): Promise<string | null> =>
  inObsidian(({ app }) => {
    const file = app.workspace.getMostRecentLeaf()?.view.getState()["file"];
    return typeof file === "string" ? file : null;
  }, undefined);

export async function inChrome<A, R>(
  callback: (context: { document: Document }, args: A) => R | Promise<R>,
  args: A,
): Promise<R> {
  return (await evaluateIn("chrome_devtools_remote", ACCOUNT_ORIGIN, {
    expression: callbackExpression(callback, "{document}", args),
  })) as R;
}
