import type { BenchState } from "#obsidian/replica-benchmark/load.ts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { requestUrl } from "obsidian";
import { expect, it, vi } from "vitest";

import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { WORKER_CLOSED } from "@zotlit/zotero-reads/contract/worker-signal.ts";

import { startBenchWorker, runCase } from "./bench.ts";
import { runBenchmark } from "./run.ts";

import { startBenchmark } from "#obsidian/replica-benchmark/load.ts";

vi.mock("obsidian", async (load) => ({
  ...(await load<typeof import("obsidian")>()),
  requestUrl: vi.fn(),
}));

it.each([
  ["server bundle", startBenchmark],
  ["Worker assets", runBenchmark],
] as const)("unload stops a benchmark while it reads %s", async (_, run) => {
  const runtime = ManagedRuntime.make(Layer.empty);
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<never>();
  const request = vi.mocked(requestUrl).mockImplementation(() => {
    started.resolve();
    return Object.assign(response.promise, {
      arrayBuffer: response.promise,
      json: response.promise,
      text: response.promise,
    });
  });
  const output = {
    dir: "test-benchmark",
    messages: { completed: "done", failed: "failed", mismatch: "mismatch" },
    requestUrl,
    notice: vi.fn(),
    adapter: { exists: async () => true, mkdir: vi.fn(), write: vi.fn() },
  };
  try {
    const lifetime = new AbortController();
    const state: BenchState = {
      phase: "running",
      startedAt: null,
      error: null,
      result: null,
      log: [],
    };
    const pending = run(
      { serverUrl: "http://localhost:8765", runs: 1, cases: "" },
      { ...output, signal: lifetime.signal, bridge: effectBridge(runtime) },
      state,
    );
    await started.promise;
    lifetime.abort();
    await pending.catch((error: unknown) => {
      if (!lifetime.signal.aborted) throw error;
    });
    expect(state.error).toBeNull();
    expect(output.adapter.write).not.toHaveBeenCalled();
  } finally {
    response.reject(new Error("fixture closed"));
    request.mockReset();
    await runtime.dispose();
  }
});

it("closes the restarted Worker before removing its pool when the step fails", async () => {
  const active = new Set<number>();
  let starts = 0;
  let pool = false;
  const controller = new AbortController();
  const start: Parameters<typeof runCase>[0] = async () => {
    starts++;
    const id = starts;
    active.add(id);
    pool = true;
    if (starts === 2) controller.abort(new Error("restart measurement failed"));
    return {
      client: { signal: controller.signal } as Awaited<
        ReturnType<typeof start>
      >["client"],
      close: async () => {
        active.delete(id);
      },
    };
  };
  const directory = {
    getDirectoryHandle: async () => directory,
    removeEntry: async () => {
      if (active.size > 0) throw new Error("pool still open");
      pool = false;
    },
  };
  vi.stubGlobal("navigator", {
    storage: { getDirectory: async () => directory },
  });
  try {
    await expect(
      runCase(
        start,
        {
          manifest: vi.fn(),
          step: async () => ({ apiUrl: "http://localhost" }),
          stats: vi.fn(),
        },
        {
          benchCase: {
            name: "restart",
            steps: [{ kind: "reset" }, { kind: "restart", label: "reopen" }],
          },
          run: 1,
          poolDirectory: "/fixture",
          log: vi.fn(),
        },
      ),
    ).rejects.toThrow("restart measurement failed");
    expect(starts).toBe(2);
    expect(active.size).toBe(0);
    expect(pool).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("waits for the browser Worker to close the database before releasing its owner", async () => {
  const closing = Promise.withResolvers<void>();
  const terminated = vi.fn();
  const started = Promise.withResolvers<EventTarget>();
  class DatabaseWorker extends EventTarget {
    constructor() {
      super();
      started.resolve(this);
      setTimeout(
        () => this.dispatchEvent(new MessageEvent("message", { data: [0] })),
        0,
      );
    }
    postMessage(message: unknown) {
      if (!Array.isArray(message)) return;
      if (message[0] === 1) closing.resolve();
      const call: unknown = message[1];
      if (
        typeof call === "object" &&
        call !== null &&
        "tag" in call &&
        call.tag === "Ping"
      )
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent("message", {
              data: [
                1,
                {
                  _tag: "Exit",
                  requestId: "id" in call ? call.id : undefined,
                  exit: { _tag: "Success", value: null },
                },
              ],
            }),
          ),
        );
    }
    terminate = terminated;
  }
  vi.stubGlobal("Worker", DatabaseWorker);
  try {
    const worker = await startBenchWorker(
      {
        source: "",
        floor: "",
        wasm: new Uint8Array(),
        tokenizerVersion: 1,
        execute: Effect.runPromise,
        send: requestUrl,
      },
      { apiUrl: "http://localhost", poolDirectory: "/test" },
    );
    await worker.client.run(worker.client.Ping());
    const release = worker.close();
    await closing.promise;
    expect(terminated).not.toHaveBeenCalled();
    (await started.promise).dispatchEvent(
      new MessageEvent("message", { data: WORKER_CLOSED }),
    );
    await release;
    expect(terminated).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
