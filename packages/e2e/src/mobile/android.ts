import type { PageApp } from "#page-host.ts";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { regex } from "@zotlit/config/regex";

const execFileAsync = promisify(execFile);

export const EMULATOR_PORT = 5570;
export const SERIAL = `emulator-${EMULATOR_PORT}`;
export const OBSIDIAN_PACKAGE = "md.obsidian";
export const ACCOUNT_ORIGIN = "http://localhost:8898";
export const API_ORIGIN = "http://127.0.0.1:8897";

export const androidHome =
  process.env.ANDROID_HOME ?? "/opt/homebrew/share/android-commandlinetools";

export const androidEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== "ZOTLIT_E2E_CLOUD_PASSWORD",
    ),
  ),
  ANDROID_HOME: androidHome,
  JAVA_HOME:
    process.env.JAVA_HOME ??
    "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home",
};

export async function adb(
  args: readonly string[],
  timeoutMs = 20_000,
): Promise<string> {
  const { stdout } = await execFileAsync(
    `${androidHome}/platform-tools/adb`,
    ["-s", SERIAL, ...args],
    { timeout: timeoutMs, env: androidEnv, maxBuffer: 1 << 24 },
  );
  return stdout;
}

export async function savedLogcat(): Promise<string> {
  return (await adb(["logcat", "-d", "-v", "time"])).replaceAll(
    regex("((?:obsidian|https?)://[^\\s?]*)\\?\\S*", "g"),
    "$1?(query removed)",
  );
}

export async function screenshot(path: string): Promise<void> {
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
  await writeFile(path, stdout);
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

const forwards = new Map<string, number>();

async function forwardPort(socket: string): Promise<number> {
  const known = forwards.get(socket);
  if (known !== undefined) return known;
  const port = Number(
    (await adb(["forward", "tcp:0", `localabstract:${socket}`])).trim(),
  );
  forwards.set(socket, port);
  return port;
}

async function webViewSocket(): Promise<string> {
  const pid = (await adb(["shell", "pidof", OBSIDIAN_PACKAGE])).trim();
  if (pid === "") throw new Error("Obsidian is not running on the emulator");
  return `webview_devtools_remote_${pid}`;
}

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

async function evaluateIn(
  socket: string,
  urlPrefix: string,
  {
    expression,
    timeoutMs = 30_000,
  }: { expression: string; timeoutMs?: number },
): Promise<unknown> {
  const port = await forwardPort(socket);
  const targets = (await (
    await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(10_000),
    })
  ).json()) as Target[];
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

export async function inObsidian<A, R>(
  callback: (context: { app: PageApp }, args: A) => R | Promise<R>,
  args: A,
  timeoutMs?: number,
): Promise<R> {
  return (await evaluateIn(await webViewSocket(), "http://localhost/", {
    expression: callbackExpression(callback, "{app:globalThis.app}", args),
    timeoutMs,
  })) as R;
}

export async function inChrome<A, R>(
  callback: (context: { document: Document }, args: A) => R | Promise<R>,
  args: A,
): Promise<R> {
  return (await evaluateIn("chrome_devtools_remote", ACCOUNT_ORIGIN, {
    expression: callbackExpression(callback, "{document}", args),
  })) as R;
}
