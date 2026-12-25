import type { Settings } from "#core/settings/schema.ts";
import type { Effect } from "effect";
import type { App, PluginManifest, SettingDefinitionItem } from "obsidian";

import type { SettingTabEnv, SettingTabShape } from "./effect-tab.ts";

export type SettingsKey = keyof Settings;

// oxlint-disable-next-line typescript/no-empty-object-type -- each page's owner fills it by declaration merging
export interface SettingTabSlots {}

export interface SettingTabContext {
  tab: SettingTabShape;
  app: App;
  manifest: PluginManifest;
  /** The version of the running build; `manifest.version` can name another. */
  version: string;
  slot(id: keyof SettingTabSlots): SettingDefinitionItem<SettingsKey>[];
  whenShown(
    key: string,
    effect: Effect.Effect<void, never, SettingTabEnv>,
  ): void;
}
