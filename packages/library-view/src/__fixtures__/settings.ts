import type { Layer } from "effect";
import { Schema } from "effect";
import type { Plugin } from "obsidian";

import { readerSettings } from "@zotlit/annotations/obsidian/pdf-annotation-editor/settings.ts";
import { citationSettings } from "@zotlit/citations/core/citation-index/settings.ts";
import { buildSettings as buildDefinedSettings } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import type { SettingsFixtureOptions as DefinedSettingsOptions } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import { attachmentSettings } from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import { databaseSettings } from "@zotlit/plugin-services/core/database/settings.ts";
import { itemLookupSettings } from "@zotlit/plugin-services/core/item-lookup/settings.ts";
import { libraryScopeSettings } from "@zotlit/plugin-services/core/library-scope/settings.ts";
import { serverSettings } from "@zotlit/plugin-services/core/local-server/settings.ts";
import { logSettings } from "@zotlit/plugin-services/core/log/settings.ts";
import type {
  Settings,
  SettingsDefinition,
} from "@zotlit/plugin-services/core/settings/schema.ts";
import { layerPluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type {
  PluginSettings,
  PluginSettingsOptions,
} from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { noteImportSettings } from "@zotlit/notes/core/note-import/settings.ts";
import { templateSettings } from "@zotlit/notes/core/template/settings.ts";
import { profileSettings } from "@zotlit/notes/obsidian/profile/settings.ts";

import { librarySettings } from "#core/library/settings.ts";
import { releaseSettings } from "#core/release/settings.ts";
import { welcomeSettings } from "#core/welcome/settings.ts";

export const defaults = Object.freeze({
  ...logSettings.defaults,
  ...citationSettings.defaults,
  ...itemLookupSettings.defaults,
  ...profileSettings.defaults,
  ...templateSettings.defaults,
  ...noteImportSettings.defaults,
  ...serverSettings.defaults,
  ...databaseSettings.defaults,
  ...libraryScopeSettings.defaults,
  ...attachmentSettings.defaults,
  ...readerSettings.defaults,
  ...librarySettings.defaults,
  ...welcomeSettings.defaults,
  ...releaseSettings.defaults,
}) as Readonly<Settings>;

function schemaOf(
  entries: Schema.Struct.Fields,
): SettingsDefinition["schema"];
function schemaOf(entries: Schema.Struct.Fields): unknown {
  return Schema.Struct(entries);
}

const schema = schemaOf({
  ...logSettings.entries,
  ...citationSettings.entries,
  ...itemLookupSettings.entries,
  ...profileSettings.entries,
  ...templateSettings.entries,
  ...noteImportSettings.entries,
  ...serverSettings.entries,
  ...databaseSettings.entries,
  ...libraryScopeSettings.entries,
  ...attachmentSettings.entries,
  ...readerSettings.entries,
  ...librarySettings.entries,
  ...welcomeSettings.entries,
  ...releaseSettings.entries,
});

export const settingsDefinition: SettingsDefinition = { schema, defaults };

export function layerSettings(
  plugin: Pick<Plugin, "loadData" | "saveData">,
  options: Partial<PluginSettingsOptions> = {},
): Layer.Layer<PluginSettings> {
  return layerPluginSettings(plugin, {
    definition: settingsDefinition,
    ...options,
  });
}

export const buildSettings = (
  options: Omit<DefinedSettingsOptions, "definition">,
) => buildDefinedSettings({ definition: settingsDefinition, ...options });
