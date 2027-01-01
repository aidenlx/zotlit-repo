import { Effect, Layer } from "effect";
import type {
  App,
  Plugin,
  PluginManifest,
  PluginSettingTab,
  SecretStorage,
} from "obsidian";
import { Events } from "obsidian";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { layerTestSettings } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import { settingsDefinitionOf } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";

import type { mobileFeatures } from "#mobile/features.ts";

const pluginApp = stubService<App>("App", {
  workspace: new Events() as App["workspace"],
  internalPlugins: stubService<App["internalPlugins"]>("InternalPlugins", {
    getEnabledPluginById: () => null,
  }),
  appId: "mobile-vault",
  loadLocalStorage: () => null,
  saveLocalStorage: () => {},
  secretStorage: stubService<SecretStorage>("SecretStorage", {
    getSecret: () => null,
  }),
});

export const mobileHostBase = (
  features: typeof mobileFeatures,
  notifier = testNotifier(),
  onSettingTab: (tab: PluginSettingTab) => void = () => {},
) => {
  const base = Layer.mergeAll(
    layerHost(),
    layerTestObsidianEnv(),
    notifier.layer,
    testPluginHost({
      onViewCreated: () => Effect.succeed(false),
      registerObsidianProtocolHandler: () => {},
      registerMarkdownPostProcessor: (processor) => processor,
      registerEditorExtension: () => {},
      registerHoverLinkSource: () => {},
      registerCliCommand: () => {},
      addSettingTab: (build) =>
        Effect.sync(() => {
          const tab = build(
            stubService<Plugin>("Plugin", {
              app: pluginApp,
              manifest: stubService<PluginManifest>("PluginManifest", {
                id: "zotlit",
              }),
            }),
          );
          onSettingTab(tab);
          return tab;
        }),
      closeSettings: Effect.void,
      app: pluginApp,
      version: "0.0.0",
      manifest: { id: "zotlit", version: "0.0.0" },
    }).layer,
    layerBuiltGraph,
    Layer.succeed(
      ObsidianApp,
      stubService<App>("App", {
        appId: "mobile-vault",
        loadLocalStorage: () => null,
        saveLocalStorage: () => {},
        plugins: Object.assign(new Events(), {
          plugins: {},
          manifests: {},
          loadManifest: () => Promise.resolve(),
          installPlugin: () => Promise.resolve(false),
          disablePlugin: () => Promise.resolve(),
          enablePlugin: () => Promise.resolve(true),
          enablePluginAndSave: () => Promise.resolve(true),
        }),
        secretStorage: stubService<SecretStorage>("SecretStorage", {
          getSecret: () => null,
          setSecret: () => {},
        }),
      }),
    ),
    layerTestSettings(
      { loadData: async () => null, saveData: async () => {} },
      { definition: settingsDefinitionOf(features) },
    ),
  );
  return Layer.mergeAll(
    layerResourcePackPlatform("core"),
    Layer.mock(PackGate)({}),
  ).pipe(Layer.provideMerge(base));
};
