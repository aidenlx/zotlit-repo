import type { Layer } from "effect";

import type { PluginData } from "@zotlit/plugin-services/obsidian/settings/plugin-data.ts";
import { layerPluginSettingsOf } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type {
  PluginSettings,
  PluginSettingsOptions,
} from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { settingsMigrations } from "./migrate.ts";
import { settingsDefinition } from "./schema.ts";

export type SettingsOptions = Partial<PluginSettingsOptions>;

export const withHost = (options: SettingsOptions): PluginSettingsOptions => ({
  definition: settingsDefinition,
  ...settingsMigrations,
  ...options,
});

export function layerSettingsOf(
  options: SettingsOptions = {},
): Layer.Layer<PluginSettings, never, PluginData> {
  return layerPluginSettingsOf(withHost(options));
}
