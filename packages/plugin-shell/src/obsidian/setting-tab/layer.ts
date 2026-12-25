import type { Feature } from "#obsidian/feature.ts";
import { Duration, Effect, Layer, Stream } from "effect";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import {
  forkAfterGraph,
  GraphBuilt,
} from "@zotlit/plugin-kernel/graph-built.ts";
import { makeSettingTab } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import type {
  SettingTab,
  SettingTabEnv,
} from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import type { SettingTabOrder } from "./tab.ts";
import { ShellSettingTab } from "./tab.ts";

// Joins changes that come together, because a rebuild renders every render row again.
const REBUILD_SETTLE = Duration.millis(50);

export function layerSettingTab(
  features: readonly Feature[],
  order: SettingTabOrder,
): Layer.Layer<never, never, Exclude<SettingTabEnv, SettingTab> | GraphBuilt> {
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* PluginHost;
      const graph = yield* GraphBuilt;
      const signals = yield* Effect.forEach(
        features.flatMap((feature) => feature.settingTab.rebuild ?? []),
        (signal) => signal,
        { concurrency: 1 },
      );
      let tab: ShellSettingTab | undefined;
      const service = yield* makeSettingTab(() => tab?.update());
      // Obsidian builds every row when it adds the tab, and the rows read the
      // outcomes of startAfterGraph synchronously.
      yield* forkAfterGraph(
        Effect.map(
          Effect.andThen(
            graph.settled,
            host.addSettingTab(
              (plugin) =>
                new ShellSettingTab(
                  plugin,
                  { tab: service, version: host.version },
                  { features, order },
                ),
            ),
          ),
          (added) => {
            tab = added;
          },
        ),
      );
      if (signals.length === 0) return;
      yield* forkEach(
        Stream.mergeAll(signals, { concurrency: "unbounded" }).pipe(
          Stream.debounce(REBUILD_SETTLE),
        ),
        () => service.update,
      );
    }),
  );
}
