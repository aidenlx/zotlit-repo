import type { Plugin } from "obsidian";
import { requestUrl } from "obsidian";

import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/development/messages.ts";

import type { BenchmarkSettings, BenchState } from "./load.ts";
import { startBenchmark } from "./load.ts";

interface Handle {
  configure(settings: BenchmarkSettings): void;
  state: BenchState;
}

export function registerReplicaBenchmark(
  plugin: Plugin & { replicaBenchmark?: Handle },
  signal: AbortSignal,
  bridge: EffectBridge,
) {
  const initial = (): BenchState => ({
    phase: "idle",
    error: null,
    result: null,
    log: [],
    startedAt: null,
  });
  const defaults = {
    serverUrl:
      typeof __REPLICA_BENCH_SERVER__ === "string"
        ? __REPLICA_BENCH_SERVER__
        : "http://127.0.0.1:8765",
    runs: 1,
    cases: "",
  };
  let next: BenchmarkSettings = defaults;
  let pending: Promise<void> | undefined;
  const handle: Handle = {
    state: initial(),
    configure(settings) {
      next = settings;
    },
  };
  plugin.replicaBenchmark = handle;
  const pluginDir =
    plugin.manifest.dir ??
    `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
  const host = {
    messages: {
      completed: m.dev_replica_benchmark_completed(),
      failed: m.dev_replica_benchmark_failed(),
      mismatch: m.dev_replica_benchmark_build_mismatch(),
    },
    signal,
    bridge,
    requestUrl,
    http: requestUrlHttpClient(),
    adapter: plugin.app.vault.adapter,
    dir: `${pluginDir}/replica-benchmark`,
    notice: (text: string) => new BaseNotice(text),
  };
  plugin.addCommand({
    id: "run-replica-benchmark",
    name: m.dev_replica_benchmark_command(),
    callback() {
      if (pending || signal.aborted) return;
      const state = initial();
      state.phase = "running";
      handle.state = state;
      pending = startBenchmark(next, host, state)
        .catch((error) => {
          if (signal.aborted) return;
          state.phase = "failed";
          state.error = String(error);
          host.notice(`${host.messages.failed} ${state.error}`);
        })
        .finally(() => {
          pending = undefined;
        });
      next = defaults;
    },
  });
  return () => {
    delete plugin.replicaBenchmark;
    return pending;
  };
}
