import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import type { App, Plugin } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { obsidianListener } from "@zotlit/obsidian-kit/obsidian-event-source.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { RequiredPackName } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import {
  packRelease,
  PACKS,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";

import type {
  GatePrompt,
  PackGateState,
  PackProblem,
} from "./pack-gate-state.ts";
import { gatePrompt, gateState, versionProblem } from "./pack-gate-state.ts";

const packVersion = (
  { plugins }: App,
  pack: RequiredPackName,
): string | undefined => plugins.manifests[PACKS[pack].id]?.version;

export const requiredPackProblem = (
  app: App,
  pack: RequiredPackName,
): PackProblem | null =>
  versionProblem(packVersion(app, pack), packRelease(pack).version);

export class PackGate extends Context.Service<
  PackGate,
  {
    readonly prompts: Stream.Stream<GatePrompt | null>;
    readonly install: Effect.Effect<void>;
    readonly showPrompt: Effect.Effect<void>;
  }
>()("zotlit/plugin-shell/PackGate") {}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PackGate: PackGate;
  }
}

export const layerPackGate = (
  { manifest }: Plugin,
  {
    requiredPack,
    closedBy,
  }: {
    readonly requiredPack: RequiredPackName;
    readonly closedBy: PackProblem | null;
  },
): Layer.Layer<PackGate, never, ObsidianApp | ResourcePackPlatform> =>
  Layer.effect(
    PackGate,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      const { required } = yield* ResourcePackPlatform;
      const bridge = yield* scopedBridge;
      const { plugins, setting } = app;

      let reloading: Promise<unknown> | undefined;
      const reload = () => {
        // Obsidian empties the settings when the plugin of the open tab stops.
        const inSettings =
          setting.isOpen && setting.activeTab?.id === manifest.id;
        reloading ??= plugins
          .disablePlugin(manifest.id)
          .then(() => plugins.enablePlugin(manifest.id))
          .then(() => {
            if (inSettings) setting.openTabById(manifest.id);
          });
      };
      const installed = packVersion(app, requiredPack);
      yield* obsidianListener(plugins, "changed", () => {
        if (packVersion(app, requiredPack) !== installed) reload();
      });

      const names = {
        plugin: manifest.name,
        pack: required.name,
        release: packRelease(requiredPack),
      };
      const promptOf = (state: PackGateState): GatePrompt | null =>
        state.state === "ready" ? null : gatePrompt(state, names);
      const install = Effect.map(required.install.run, (done) => {
        if (done) reload();
      });

      let now: PackGateState = { state: "ready" };
      let notice: BaseNotice | undefined;
      const title =
        closedBy === null
          ? m.notice_resource_pack(names)
          : m.settings_resource_pack_gate_title(names);
      const showPrompt = Effect.sync(() => {
        notice?.hide();
        const prompt = promptOf(now);
        // Obsidian shows a notice of its own while it installs.
        notice = prompt?.installLabel
          ? new BaseNotice(
              {
                title,
                lines: [prompt.text],
                actions: [
                  {
                    label: prompt.installLabel,
                    run: () => bridge.runAndForget(install),
                  },
                ],
              },
              0,
            )
          : undefined;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => notice?.hide()));

      const states = Stream.zipLatest(
        SubscriptionRef.changes(required.damaged),
        SubscriptionRef.changes(required.install.state),
      ).pipe(
        Stream.map(([damaged, install]) =>
          gateState(
            closedBy ?? (damaged ? { state: "damaged" } : null),
            install,
          ),
        ),
      );
      yield* states.pipe(
        Stream.runForEach((next) => {
          now = next;
          return showPrompt;
        }),
        Effect.forkScoped,
      );
      return PackGate.of({
        prompts: Stream.map(states, (state) => promptOf(state)),
        install,
        showPrompt,
      });
    }),
  );
