import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import type { App, Plugin } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { obsidianListener } from "@zotlit/obsidian-kit/obsidian-event-source.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  packRelease,
  PACKS,
  RESOURCE_PACK_ID,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import {
  packHolds,
  packLocation,
} from "@zotlit/plugin-services/obsidian/managed-binary/pack-location.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";

import type {
  GatePrompt,
  PackGateState,
  PackProblem,
} from "./pack-gate-state.ts";
import {
  entriesProblem,
  gatePrompt,
  gateState,
  versionProblem,
  ZOTLIT_ID,
} from "./pack-gate-state.ts";

/** What a plugin asks of the installed core Resource Pack: the version of the plugin, or the entries that the plugin pins. */
export type CorePackCheck = "own-version" | "pinned-entries";

export async function corePackProblem(
  app: App,
  check: CorePackCheck,
): Promise<PackProblem | null> {
  const pack = packLocation(app, "core");
  const pinned = packRelease("core").version;
  if (check === "own-version") return versionProblem(pack?.version, pinned);
  return entriesProblem({
    installed: pack?.version,
    pinned,
    held: pack !== null && (await packHolds(pack, __ACCEPTED_BINARIES__)),
    zotlit: app.plugins.manifests[ZOTLIT_ID]?.version,
  });
}

export class PackGate extends Context.Service<
  PackGate,
  {
    readonly prompts: Stream.Stream<GatePrompt | null>;
    /** Does what the button of the current prompt says. An install goes on when its caller closes. */
    readonly act: Effect.Effect<void>;
    readonly showPrompt: Effect.Effect<void>;
  }
>()("zotlit/plugin-shell/PackGate") {}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PackGate: PackGate;
  }
}

const packVersion = ({ plugins }: App): string | undefined =>
  plugins.manifests[RESOURCE_PACK_ID]?.version;

/** ZotLit pins the pack of its own version, so its gate already asks for this one. */
const zotlitAsksFor = ({ plugins }: App, pinned: string): boolean =>
  plugins.enabledPlugins.has(ZOTLIT_ID) &&
  plugins.manifests[ZOTLIT_ID]?.version === pinned;

/** `closedBy` keeps the features of the plugin off. Without it, the gate is open, and a damaged pack closes nothing. */
export const layerPackGate = (
  { manifest }: Plugin,
  closedBy: PackProblem | null,
): Layer.Layer<PackGate, never, ObsidianApp | ResourcePackPlatform> =>
  Layer.effect(
    PackGate,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      const { core } = yield* ResourcePackPlatform;
      const bridge = yield* scopedBridge;
      const { plugins, setting } = app;
      const release = packRelease("core");

      // Outside the scope, which the reload closes.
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
      const installed = packVersion(app);
      yield* obsidianListener(plugins, "changed", () => {
        if (packVersion(app) !== installed) reload();
      });

      let now: PackGateState = { state: "ready" };
      const promptOf = (state: PackGateState): GatePrompt | null =>
        state.state === "ready" ? null : gatePrompt(state, manifest, release);
      const act = () => {
        const action = promptOf(now)?.action;
        if (action?.kind === "open-page")
          window.open(showPluginPage(action.id));
        if (action?.kind === "install")
          bridge.runAndForget(
            Effect.map(core.install.run(action.version), (done) => {
              if (done) reload();
            }),
          );
      };

      // Two notices for one pack would ask the user to install it two times.
      const silent =
        manifest.id !== ZOTLIT_ID &&
        closedBy !== null &&
        "pinned" in closedBy &&
        zotlitAsksFor(app, closedBy.pinned);
      let notice: BaseNotice | undefined;
      const title =
        closedBy === null
          ? m.notice_resource_pack({ pack: PACKS.core.name })
          : m.settings_resource_pack_gate_title({
              plugin: manifest.name,
              pack: PACKS.core.name,
            });
      const showPrompt = Effect.sync(() => {
        notice?.hide();
        const prompt = silent ? null : promptOf(now);
        // Obsidian shows a notice of its own while it installs.
        notice = prompt?.action
          ? new BaseNotice(
              {
                title,
                lines: [prompt.text],
                actions: [{ label: prompt.action.label, run: act }],
              },
              0,
            )
          : undefined;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => notice?.hide()));

      const states = Stream.zipLatest(
        SubscriptionRef.changes(core.damaged),
        SubscriptionRef.changes(core.install.state),
      ).pipe(
        Stream.map(([damaged, install]) =>
          gateState(
            closedBy ??
              (damaged && installed !== undefined
                ? { state: "damaged", installed }
                : null),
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
        act: Effect.sync(act),
        showPrompt,
      });
    }),
  );
