import { execFile } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { ProbeState } from "./android-probe.ts";
import {
  EXIT,
  parseRendererLog,
  parseRendererTick,
  POLL_PROBE,
  probeAnswer,
  startExpression,
} from "./android-probe.ts";
import type { EvalAnswer, PhoneTransport } from "./transport.ts";

const run = promisify(execFile);
const PACKAGE = "md.obsidian";
const CALL_MS = 15_000;
const SAMPLE_MS = 2000;
const RENDERERS = String.raw`for p in $(ps -A -o PID,NAME | grep 'com.google.android.webview:sandboxed_process' | awk '{print $1}'); do echo "== $p"; dumpsys meminfo $p | grep 'TOTAL PSS'; grep VmHWM /proc/$p/status; done`;

async function cdpSession(url: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map<number, (value: unknown) => void>();
  let next = 0;
  socket.addEventListener("message", ({ data }) => {
    const answer = JSON.parse(String(data)) as {
      readonly id?: number;
      readonly result?: { readonly result?: { readonly value?: unknown } };
    };
    if (answer.id !== undefined)
      pending.get(answer.id)?.(answer.result?.result?.value);
  });
  return {
    closed: () => socket.readyState !== WebSocket.OPEN,
    evaluate: async (expression: string): Promise<unknown> => {
      const id = ++next;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answer = new Promise((resolve, reject) => {
        pending.set(id, resolve);
        timer = setTimeout(() => reject(new Error("no answer")), CALL_MS);
      });
      socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
      try {
        return await answer;
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
    [Symbol.dispose]: () => socket.close(),
  };
}

export function androidTransport({
  serial,
  cdpPort,
}: {
  readonly serial: string;
  readonly cdpPort: number;
}): PhoneTransport {
  const adb = async (args: readonly string[]) =>
    (await run("adb", ["-s", serial, ...args], { maxBuffer: 1 << 24 })).stdout;
  let forwarded: string | null = null;
  let forwardMade = false;
  const reversed: number[] = [];

  async function page(): Promise<string | null> {
    const pid = (await adb(["shell", "pidof", PACKAGE])).trim();
    if (!pid) return null;
    if (pid !== forwarded) {
      await adb([
        "forward",
        `tcp:${cdpPort}`,
        `localabstract:webview_devtools_remote_${pid}`,
      ]);
      forwardMade = true;
      forwarded = pid;
    }
    const targets = (await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(
      (answer) => answer.json(),
    )) as readonly {
      readonly type: string;
      readonly url: string;
      readonly webSocketDebuggerUrl: string;
    }[];
    return (
      targets.find(
        (target) =>
          target.type === "page" && target.url.startsWith("http://localhost"),
      )?.webSocketDebuggerUrl ?? null
    );
  }

  async function evaluate(file: string, seconds: number): Promise<EvalAnswer> {
    const source = await readFile(file, "utf8");
    const url = await page().catch(() => null);
    if (!url)
      return {
        status: EXIT.noAnswer,
        stdout: "NO PAGE: Obsidian is not open on the phone",
      };
    try {
      using session = await cdpSession(url);
      const origin = (await session.evaluate(
        "performance.timeOrigin",
      )) as number;
      await session.evaluate(startExpression(source));
      const deadline = performance.now() + seconds * 1000;
      while (performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (session.closed())
          return {
            status: EXIT.reloaded,
            stdout: "PAGE RELOADED: the page that ran the expression is gone",
          };
        const state = JSON.parse(
          (await session.evaluate(POLL_PROBE)) as string,
        ) as ProbeState;
        const answer = probeAnswer(state, origin);
        if (answer) {
          if (answer.status === 0 || answer.status === EXIT.error)
            await session.evaluate("delete globalThis.__probe; 'ok'");
          return answer;
        }
      }
      return {
        status: EXIT.noAnswer,
        stdout: `TIMEOUT after ${seconds} s: the expression is still running in the page`,
      };
    } catch (error) {
      return {
        status: EXIT.noAnswer,
        stdout: `NO ANSWER: ${String(error)}; the phone is locked or Obsidian is in the background`,
      };
    }
  }

  return {
    memory: "Renderer PSS + swap PSS",
    lock: join(tmpdir(), `zotlit-phone-search-android-${serial}.lock`),
    host: async (port) => {
      await adb(["reverse", `tcp:${port}`, `tcp:${port}`]);
      reversed.push(port);
      return "127.0.0.1";
    },
    evaluate,
    relaunch: async () => {
      await adb(["shell", "am", "force-stop", PACKAGE]);
      forwarded = null;
      const started = await adb([
        "shell",
        "am",
        "start",
        "-W",
        "-n",
        `${PACKAGE}/.MainActivity`,
      ]);
      if (!started.includes("Status: ok"))
        throw new Error(`The start of Obsidian on the phone gave: ${started}`);
    },
    monitor: (log, seconds) => {
      writeFileSync(log, "");
      const until = performance.now() + seconds * 1000;
      let stopped = false;
      const tick = async () => {
        while (!stopped && performance.now() < until) {
          const at = Math.floor(
            Temporal.Now.instant().epochMilliseconds / 1000,
          );
          const text = await adb(["shell", RENDERERS]).catch(() => "");
          for (const sample of parseRendererTick(text))
            appendFileSync(log, `${at} ${JSON.stringify(sample)}\n`);
          await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
        }
      };
      void tick();
      return {
        stop: () => {
          stopped = true;
        },
      };
    },
    samples: parseRendererLog,
    close: async () => {
      for (const port of reversed)
        await adb(["reverse", "--remove", `tcp:${port}`]).catch(() => "");
      if (forwardMade)
        await adb(["forward", "--remove", `tcp:${cdpPort}`]).catch(() => "");
    },
  };
}

export async function androidModel(serial: string): Promise<string> {
  const { stdout } = await run("adb", ["-s", serial, "get-state"]).catch(
    (error: unknown) => {
      throw new Error(
        `adb cannot reach the phone ${serial}: connect it, unlock it and accept "Allow USB debugging?" (${String(error)})`,
      );
    },
  );
  if (stdout.trim() !== "device")
    throw new Error(`The phone ${serial} is ${stdout.trim()}, not ready`);
  return (
    await run("adb", ["-s", serial, "shell", "getprop", "ro.product.model"])
  ).stdout.trim();
}
