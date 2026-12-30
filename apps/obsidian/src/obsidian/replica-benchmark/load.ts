import { Effect } from "effect";
import type { HttpClient } from "effect/http";
import type { DataAdapter, requestUrl as request } from "obsidian";
import digest from "virtual:replica-benchmark-digest";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

export interface BenchmarkSettings {
  serverUrl: string;
  platform?: string;
  runs: number;
  cases: string;
}

export interface BenchState {
  phase: "idle" | "running" | "done" | "failed";
  startedAt: number | null;
  log: string[];
  result: unknown;
  error: string | null;
}

export type BenchmarkHost = {
  readonly messages: { completed: string; failed: string; mismatch: string };
  readonly bridge: EffectBridge;
  readonly signal: AbortSignal;
  readonly requestUrl: typeof request;
  readonly http: HttpClient.HttpClient;
  readonly notice: (text: string) => void;
  readonly adapter: Pick<DataAdapter, "exists" | "mkdir" | "write">;
  readonly dir: string;
};

function isBenchmarkModule(
  value: unknown,
): value is { runBenchmark: typeof startBenchmark } {
  return (
    typeof value === "object" &&
    value !== null &&
    "runBenchmark" in value &&
    typeof value.runBenchmark === "function"
  );
}

export async function startBenchmark(
  settings: BenchmarkSettings,
  host: BenchmarkHost,
  state: BenchState,
): Promise<void> {
  const response = await host.bridge.runPromise(
    Effect.promise(() =>
      host.requestUrl(
        new URL("__fixture/worker/benchmark.mjs", settings.serverUrl).href,
      ),
    ),
    { signal: host.signal },
  );
  const bytes = response.arrayBuffer;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (
    Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("") !==
    digest
  )
    throw new Error(host.messages.mismatch);
  host.signal.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "text/javascript" }),
  );
  try {
    // oxlint-disable-next-line no-unsanitized/method -- the hash check above admits only the benchmark module of this build
    const loaded: unknown = await import(url);
    host.signal.throwIfAborted();
    if (!isBenchmarkModule(loaded)) throw new Error(host.messages.mismatch);
    await loaded.runBenchmark(settings, host, state);
  } finally {
    URL.revokeObjectURL(url);
  }
}
