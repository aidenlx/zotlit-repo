import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import type { SettingDefinition } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { SearchTokenizer } from "./service.ts";

import { SEARCH_COMPONENT_ROW } from "#obsidian/item-lookup/search-component.ts";
import { packBinaryDefinition } from "#obsidian/managed-binary/pack-row.ts";

export function searchTokenizerDefinition(
  ctx: SettingTabContext,
): SettingDefinition<SettingsKey> {
  return packBinaryDefinition(ctx.tab, SearchTokenizer, {
    id: SEARCH_COMPONENT_ROW,
    name: m.settings_search_tokenizer_name(),
    desc: m.settings_search_tokenizer_desc(),
  });
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    SearchTokenizer: SearchTokenizer;
  }
}
