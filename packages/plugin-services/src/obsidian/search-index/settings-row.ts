import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import type { SettingDefinition } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { SearchIndex } from "./service.ts";

import { SEARCH_INDEX_ROW } from "#obsidian/item-lookup/search-component.ts";
import { packBinaryDefinition } from "#obsidian/managed-binary/pack-row.ts";

export function searchIndexDefinition(
  ctx: SettingTabContext,
): SettingDefinition<SettingsKey> {
  return packBinaryDefinition(ctx.tab, SearchIndex, {
    id: SEARCH_INDEX_ROW,
    name: m.settings_search_index_name(),
    desc: m.settings_search_index_desc(),
    checking: m.settings_search_index_checking(),
    ready: m.settings_search_index_ready(),
  });
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    SearchIndex: SearchIndex;
  }
}
