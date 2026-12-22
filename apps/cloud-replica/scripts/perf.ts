import { execFileSync } from "node:child_process";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { advanceCase, serveCase, waitForEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const { case: workloadCase } = await yargs(hideBin(process.argv))
  .command(
    "$0 [case]",
    "Measure the first, later and no-change syncs of a workload case in workerd.",
  )
  .positional("case", {
    type: "string",
    default: "large@1#1/scattered-edits",
    describe: "the workload case",
  })
  .strict()
  .version(false)
  .parse();
const INSPECTOR_PORT = 9329;
const GC_BEFORE_SAMPLE = process.env.GC_BEFORE_SAMPLE === "1";

function workerdPid(): number {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="])
    .toString()
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/u, 3) as [string, string, string]);
  const children = (pid: number): number[] =>
    rows
      .filter(([, ppid]) => Number(ppid) === pid)
      .flatMap(([child]) => [Number(child), ...children(Number(child))]);
  const found = children(process.pid).filter((pid) =>
    rows.find(([row]) => Number(row) === pid)?.[2]?.endsWith("workerd"),
  );
  if (found.length !== 1)
    throw new Error(`Found ${found.length} workerd processes`);
  return found[0]!;
}

function cpuSeconds(pid: number): number {
  const time = execFileSync("ps", ["-o", "time=", "-p", String(pid)])
    .toString()
    .trim();
  return time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

interface HeapUsage {
  readonly usedSize: number;
  readonly totalSize: number;
  readonly backingStorageSize: number;
}

interface Peak extends HeapUsage {
  readonly sum: number;
}

const NO_PEAK: Peak = {
  usedSize: 0,
  totalSize: 0,
  backingStorageSize: 0,
  sum: 0,
};

async function heapSampler() {
  const targets = (await (
    await fetch(`http://127.0.0.1:${INSPECTOR_PORT}/json/list`)
  ).json()) as { id: string; webSocketDebuggerUrl: string }[];
  const target = targets.find(({ id }) => id === "core:user:replica")!;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const waiting = new Map<number, (result: unknown) => void>();
  const contexts: number[] = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data)) as {
      id?: number;
      result?: unknown;
      method?: string;
      params?: { context?: { id: number } };
    };
    if (message.id !== undefined) waiting.get(message.id)?.(message.result);
    if (message.params?.context !== undefined)
      contexts.push(message.params.context.id);
  });
  const send = <T>(method: string, params: object = {}) =>
    new Promise<T>((resolve) => {
      waiting.set(++id, (result) => resolve(result as T));
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  const collectedUsage = async () => {
    await send("HeapProfiler.collectGarbage");
    return send<HeapUsage>("Runtime.getHeapUsage");
  };
  /** One collection of the inspector can leave garbage that a second collection frees. */
  const usage = async () => {
    if (!GC_BEFORE_SAMPLE) return send<HeapUsage>("Runtime.getHeapUsage");
    const first = await collectedUsage();
    const second = await collectedUsage();
    return first.totalSize + first.backingStorageSize <=
      second.totalSize + second.backingStorageSize
      ? first
      : second;
  };
  let peak = NO_PEAK;
  let running = true;
  void (async () => {
    while (running) {
      const sample = await usage();
      const sum = sample.totalSize + sample.backingStorageSize;
      if (sum > peak.sum) peak = { ...sample, sum };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  /** The size of each WebAssembly memory in the isolate. A memory never shrinks, so this is the peak of each engine that is still open. */
  const wasmMemories = async (): Promise<number[]> => {
    const prototype = await send<{ result: { objectId: string } }>(
      "Runtime.evaluate",
      { expression: "WebAssembly.Memory.prototype", contextId: contexts[0] },
    );
    const found = await send<{ objects: { objectId: string } }>(
      "Runtime.queryObjects",
      { prototypeObjectId: prototype.result.objectId },
    );
    const sizes = await send<{ result: { value: number[] } }>(
      "Runtime.callFunctionOn",
      {
        objectId: found.objects.objectId,
        functionDeclaration:
          "function () { return this.map((memory) => memory.buffer.byteLength); }",
        returnByValue: true,
      },
    );
    return sizes.result.value;
  };
  return {
    wasmMemories,
    reset: () => {
      peak = NO_PEAK;
    },
    peak: () => peak,
    stop() {
      running = false;
      socket.close();
    },
  };
}

const MiB = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

await using server = await startWorkloadServer();
const served = await serveCase(server, workloadCase);
await using worker = await startReplicaWorker({
  api: served.baseUrl,
  inspectorPort: INSPECTOR_PORT,
});
await worker.call("perf", "status");
const pid = workerdPid();
const heap = await heapSampler();

const results: Record<string, unknown>[] = [];
async function measure(name: string) {
  heap.reset();
  const requests = server.requests();
  const { written } = await worker.call<{ written: number }>(
    "perf",
    "rowCounts",
  );
  const cpu = cpuSeconds(pid);
  const started = performance.now();
  await worker.call("perf", "sync", served);
  const status = await waitForEnd(worker, "perf", 60 * 60_000);
  const wall = (performance.now() - started) / 1000;
  const peak = heap.peak();
  results.push({
    sync: name,
    state: status.state,
    requests: server.requests() - requests,
    rowsWritten:
      (await worker.call<{ written: number }>("perf", "rowCounts")).written -
      written,
    wallSeconds: Math.round(wall * 10) / 10,
    workerdCpuSeconds: Math.round((cpuSeconds(pid) - cpu) * 10) / 10,
    peakHeapMiB: MiB(peak.totalSize),
    peakHeapUsedMiB: MiB(peak.usedSize),
    peakArrayBuffersMiB: MiB(peak.backingStorageSize),
    peakIsolateMiB: MiB(peak.sum),
    wasmMemoriesMiB: (await heap.wasmMemories()).map(MiB),
  });
}

await measure("first");
await advanceCase(server, workloadCase);
await measure("later");
await measure("no change");
heap.stop();
console.log(
  JSON.stringify(
    { case: workloadCase, gcBeforeSample: GC_BEFORE_SAMPLE, results },
    null,
    2,
  ),
);
