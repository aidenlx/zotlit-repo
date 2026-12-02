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
import type { EvalAnswer, PhoneTransport, WorkerSample } from "./transport.ts";

const run = promisify(execFile);
const PACKAGE = "md.obsidian";
const CALL_MS = 15_000;
const SAMPLE_MS = 2000;
const PROFILE_DIR = process.env.PHONE_CPU_PROFILE;
const RENDERERS = String.raw`for p in $(ps -A -o PID,NAME | grep 'com.google.android.webview:sandboxed_process' | awk '{print $1}'); do echo "== $p"; dumpsys meminfo $p | grep 'TOTAL PSS'; grep VmHWM /proc/$p/status; done`;

async function cdpSession(url: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map<
    number,
    (value: { readonly result?: { readonly value?: unknown } }) => void
  >();
  let next = 0;
  socket.addEventListener("message", ({ data }) => {
    const answer = JSON.parse(String(data)) as {
      readonly id?: number;
      readonly result?: { readonly result?: { readonly value?: unknown } };
    };
    if (answer.id !== undefined) pending.get(answer.id)?.(answer.result ?? {});
  });
  const call = async (method: string, params: Record<string, unknown>) => {
    const id = ++next;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<{
      readonly result?: { readonly value?: unknown };
    }>((resolve, reject) => {
      pending.set(id, resolve);
      timer = setTimeout(() => reject(new Error("no answer")), CALL_MS);
    });
    socket.send(JSON.stringify({ id, method, params }));
    try {
      return await answer;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  return {
    closed: () => socket.readyState !== WebSocket.OPEN,
    call,
    evaluate: async (expression: string): Promise<unknown> =>
      (await call("Runtime.evaluate", { expression, returnByValue: true }))
        .result?.value,
    [Symbol.dispose]: () => socket.close(),
  };
}

const MiB = 1024 * 1024;
const GAP_MS = 50;
const HEAP_SAMPLE_MS = 500;
const GAP_PROBE = `(() => {
  const probe = { gaps: [], previous: performance.now() };
  probe.id = setInterval(() => {
    const now = performance.now();
    probe.gaps.push(now - probe.previous);
    probe.previous = now;
  }, ${GAP_MS});
  globalThis.__zotlitGapProbe = probe;
  return "started";
})()`;
const GAP_STOP = `(() => {
  const probe = globalThis.__zotlitGapProbe;
  clearInterval(probe.id);
  delete globalThis.__zotlitGapProbe;
  return probe.gaps;
})()`;

async function workerSession(url: string, name: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  const found = Promise.withResolvers<string>();
  let next = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data)) as {
      readonly id?: number;
      readonly method?: string;
      readonly params?: {
        readonly sessionId: string;
        readonly targetInfo: { readonly title: string };
      };
      readonly result?: Record<string, unknown>;
    };
    if (message.id !== undefined)
      pending.get(message.id)?.(message.result ?? {});
    else if (
      message.method === "Target.attachedToTarget" &&
      message.params?.targetInfo.title === name
    )
      found.resolve(message.params.sessionId);
  });
  const send = async (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) => {
    const id = ++next;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(id, resolve);
      timer = setTimeout(
        () => reject(new Error(`no answer to ${method}`)),
        CALL_MS,
      );
    });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    try {
      return await answer;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const session = await Promise.race([
    found.promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The Worker ${name} did not attach`)),
        CALL_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  const value = async (expression: string) =>
    (
      (
        await send(
          "Runtime.evaluate",
          { expression, returnByValue: true },
          session,
        )
      ).result as { readonly value?: unknown } | undefined
    )?.value;
  const wasmBytes = async () => {
    const prototype = (
      (
        await send(
          "Runtime.evaluate",
          { expression: "WebAssembly.Memory.prototype" },
          session,
        )
      ).result as { readonly objectId: string }
    ).objectId;
    const { objects } = (await send(
      "Runtime.queryObjects",
      { prototypeObjectId: prototype },
      session,
    )) as { readonly objects: { readonly objectId: string } };
    const { result } = (await send(
      "Runtime.callFunctionOn",
      {
        objectId: objects.objectId,
        functionDeclaration:
          "function () { return this.reduce((sum, memory) => sum + memory.buffer.byteLength, 0); }",
        returnByValue: true,
      },
      session,
    )) as { readonly result: { readonly value: number } };
    return result.value;
  };
  const heapBytes = async () =>
    (
      (await send("Runtime.getHeapUsage", {}, session)) as {
        readonly usedSize: number;
      }
    ).usedSize;
  const profile = async () => {
    for (const target of [undefined, session]) {
      await send("Profiler.enable", {}, target);
      await send("Profiler.setSamplingInterval", { interval: 200 }, target);
      await send("Profiler.start", {}, target);
    }
    return async () => ({
      page: (await send("Profiler.stop", {})).profile,
      worker: (await send("Profiler.stop", {}, session)).profile,
    });
  };
  return {
    value,
    wasmBytes,
    heapBytes,
    profile,
    close: async () => {
      await send("Target.setAutoAttach", {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: true,
      }).catch(() => undefined);
      socket.close();
    },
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

  async function worker(name: string) {
    const url = await page();
    if (!url) throw new Error("Obsidian is not open on the phone");
    const session = await workerSession(url, name);
    await session.value(GAP_PROBE);
    const profiles = PROFILE_DIR ? await session.profile() : null;
    let heapPeak = await session.heapBytes();
    let sampling = true;
    const sampled = (async () => {
      while (sampling) {
        await new Promise((resolve) => setTimeout(resolve, HEAP_SAMPLE_MS));
        heapPeak = Math.max(heapPeak, await session.heapBytes().catch(() => 0));
      }
    })();
    return {
      stop: async (): Promise<WorkerSample> => {
        sampling = false;
        await sampled;
        try {
          if (profiles && PROFILE_DIR) {
            const at = Temporal.Now.instant().epochMilliseconds;
            for (const [thread, taken] of Object.entries(await profiles()))
              writeFileSync(
                join(PROFILE_DIR, `${at}-${thread}.cpuprofile`),
                JSON.stringify(taken),
              );
          }
          const gaps = (await session.value(GAP_STOP)) as number[];
          return {
            longestStopMs:
              gaps.length > 0 ? Math.round(Math.max(...gaps) - GAP_MS) : null,
            heapPeakMiB: Math.round((heapPeak / MiB) * 10) / 10,
            wasmMiB: Math.round(((await session.wasmBytes()) / MiB) * 10) / 10,
          };
        } finally {
          await session.close();
        }
      },
    };
  }

  async function ime(opening: string, query: string, everyMs: number) {
    const url = await page();
    if (!url) throw new Error("Obsidian is not open on the phone");
    using session = await cdpSession(url);
    const pause = () => new Promise((resolve) => setTimeout(resolve, everyMs));
    await session.call("Input.insertText", { text: opening });
    for (let length = 1; length <= query.length; length++) {
      await pause();
      await session.call("Input.imeSetComposition", {
        text: query.slice(0, length),
        selectionStart: length,
        selectionEnd: length,
      });
    }
    await pause();
    await session.call("Input.insertText", { text: query });
  }

  return {
    memory: "Renderer PSS + swap PSS",
    worker,
    ime,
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
