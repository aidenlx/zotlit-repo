import { Effect, Layer, Option } from "effect";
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
import { LanguagePack } from "@zotlit/plugin-services/obsidian/language-pack/service.ts";
import { layerTestSettings } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import { settingsDefinitionOf } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { makeGraphBuilt } from "@zotlit/plugin-shell/obsidian/graph-built.ts";

import type { mobileFeatures } from "#obsidian/mobile/features.ts";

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
) =>
  Layer.mergeAll(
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
    Layer.mock(LanguagePack)({
      locale: "en",
      plugin: "ZotLit",
      endonym: "English",
      refresh: Option.none(),
      situation: Effect.succeed({ kind: "unavailable" }),
    }),
    makeGraphBuilt().layer,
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
