import type { Feature } from "#obsidian/feature.ts";
import { Duration, Effect, Layer, Queue, Stream } from "effect";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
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
      const signals = yield* Effect.forEach(
        features.flatMap((feature) => feature.settingTab.rebuild ?? []),
        (signal) => signal,
        { concurrency: 1 },
      );
      const updates = yield* Queue.unbounded<void>();
      const loadChanges = yield* Queue.unbounded<void>();
      const service = yield* makeSettingTab(
        () => {
          Queue.offerUnsafe(updates, undefined);
        },
        () => {
          Queue.offerUnsafe(loadChanges, undefined);
        },
      );
      const rebuilds = Stream.merge(
        Stream.fromQueue(updates),
        Stream.mergeAll([...signals, Stream.fromQueue(loadChanges)], {
          concurrency: "unbounded",
        }).pipe(Stream.debounce(REBUILD_SETTLE)),
      );
      // Obsidian builds every row when it adds the tab, so this waits for the
      // start. A row whose value still loads says so and is drawn again later.
      yield* forkAfterGraph(
        Effect.gen(function* () {
          const tab = yield* host.addSettingTab(
            (plugin) =>
              new ShellSettingTab(
                plugin,
                { tab: service, version: host.version },
                { features, order },
              ),
          );
          yield* forkEach(rebuilds, () => {
            tab.update();
          });
        }).pipe(
          Effect.tapCause((cause) =>
            Effect.logError("The settings tab was not added", cause),
          ),
          withLogCategory("setting-tab"),
        ),
      );
    }),
  );
}
