import type {
  BenchmarkSettings,
  BenchState,
  BenchmarkHost,
} from "#obsidian/replica-benchmark/load.ts";
import { DateTime, Effect } from "effect";
import type { requestUrl as request } from "obsidian";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { engineTokenizerVersion } from "@zotlit/zotero-reads/client/web-worker.ts";

import type { BenchInput, CaseControl } from "./bench.ts";
import { runBench, summarize } from "./bench.ts";

async function input(
  server: URL,
  requestUrl: typeof request,
): Promise<Omit<BenchInput, "execute"> & { build: unknown }> {
  const asset = (name: string) =>
    requestUrl(new URL(`__fixture/worker/${name}`, server).href);
  const [source, floor, wasm, build] = await Promise.all([
    asset("worker-source.js"),
    asset("worker-floor.js"),
    asset("sqlite3.wasm"),
    asset("worker-build.json"),
  ]);
  const info = build.json as { readonly sqliteEngine: string };
  return {
    source: source.text,
    floor: floor.text,
    wasm: new Uint8Array(wasm.arrayBuffer),
    tokenizerVersion: engineTokenizerVersion(info.sqliteEngine),
    build: info,
  };
}

function caseControl(
  server: URL,
  signal: AbortSignal,
  host: { bridge: EffectBridge; requestUrl: typeof request },
): CaseControl {
  async function get<T>(path: string): Promise<T> {
    const reply = await host.bridge.runPromise(
      Effect.promise(() => host.requestUrl(new URL(path, server).href)),
      { signal },
    );
    return reply.json as T;
  }
  return {
    manifest: () => get("__fixture/ctl/manifest"),
    step: (name, index) =>
      get(`__fixture/ctl/step?case=${encodeURIComponent(name)}&index=${index}`),
    stats: () => get("__fixture/ctl/stats"),
  };
}

export async function runBenchmark(
  settings: BenchmarkSettings,
  host: BenchmarkHost,
  state: BenchState,
) {
  state.startedAt = DateTime.toEpochMillis(host.bridge.runSync(DateTime.now));
  const { adapter, dir } = host;
  let progress = Promise.resolve();
  try {
    const server = new URL(settings.serverUrl);
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    const worker = {
      ...(await host.bridge.runPromise(
        Effect.promise(() => input(server, host.requestUrl)),
        { signal: host.signal },
      )),
      execute: host.bridge.runPromise,
      signal: host.signal,
    };
    host.signal.throwIfAborted();
    const cases = settings.cases
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const done: Record<string, unknown> = {},
      details: Record<string, unknown> = {};
    const runs = await runBench(
      worker,
      caseControl(server, host.signal, {
        bridge: host.bridge,
        requestUrl: host.requestUrl,
      }),
      {
        runs: settings.runs,
        ...(cases.length > 0 && { cases }),
        onProgress: (line) => {
          if (host.signal.aborted) return;
          state.log.push(
            `${DateTime.formatIso(host.bridge.runSync(DateTime.now)).slice(11, 19)} ${line}`,
          );
          progress = progress.then(() =>
            host.signal.aborted
              ? undefined
              : adapter.write(
                  `${dir}/progress.json`,
                  JSON.stringify({ log: state.log, done, details }),
                ),
          );
        },
        onCells: ({ caseName: name, run, cells, details: observation }) => {
          const key = `${name} #${run}`;
          done[key] = cells;
          details[key] = observation;
        },
      },
    );
    await progress;
    host.signal.throwIfAborted();
    const finishedAt = DateTime.formatIso(host.bridge.runSync(DateTime.now));
    const { userAgent, hardwareConcurrency, platform } = activeWindow.navigator;
    const result = {
      device: {
        userAgent,
        cores: hardwareConcurrency,
        platform: settings.platform ?? platform,
      },
      build: worker.build,
      settings,
      finishedAt,
      summary: summarize(runs),
      runs,
    };
    const json = JSON.stringify(result, null, 1);
    const results = `${dir}/results`;
    if (!(await adapter.exists(results))) await adapter.mkdir(results);
    await adapter.write(
      `${results}/${finishedAt.replaceAll(":", "-")}.json`,
      json,
    );
    host.signal.throwIfAborted();
    await adapter.write(`${dir}/last-result.json`, json);
    state.result = result;
    state.phase = "done";
    if (!host.signal.aborted) host.notice(host.messages.completed);
  } catch (error) {
    await progress.catch(() => undefined);
    if (host.signal.aborted) return;
    state.error = error instanceof Error ? error.message : String(error);
    state.phase = "failed";
    host.notice(`${host.messages.failed} ${state.error}`);
  }
}
