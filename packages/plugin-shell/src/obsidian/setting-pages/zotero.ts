import type {
  SettingDefinitionItem,
  SettingDefinitionPage,
  SettingGroupItem,
} from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  libraryScopeRow,
  selectedLibrariesList,
} from "@zotlit/plugin-services/obsidian/library-scope/settings-rows.ts";
import { searchIndexDefinition } from "@zotlit/plugin-services/obsidian/search-index/settings-row.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

declare module "@zotlit/plugin-services/obsidian/setting-tab/context.ts" {
  interface SettingTabSlots {
    "zotero.source": unknown;
    "zotero.database": unknown;
    "zotero.sync": unknown;
    "zotero.editing": unknown;
    "zotero.search": unknown;
  }
}

export const zoteroPageSlots = {
  source: "zotero.source",
  database: "zotero.database",
  sync: "zotero.sync",
  editing: "zotero.editing",
  search: "zotero.search",
} as const;

export function zoteroPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsKey> {
  return {
    type: "page",
    id: "settings_page_zotero",
    name: m.settings_page_zotero(),
    desc: m.settings_page_zotero_desc(),
    items: zoteroPageItems(ctx),
  };
}

/**
 * In the order in which a researcher meets the choices. Device-specific location
 * details go one page deeper.
 */
function zoteroPageItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return [
    ...ctx.slot(zoteroPageSlots.source),
    ...ctx.slot(zoteroPageSlots.database),
    {
      type: "group",
      id: "settings_zotero_libraries",
      heading: m.settings_zotero_libraries_heading(),
      items: [libraryScopeRow(ctx)],
    },
    // Outside the group above, because an Obsidian group cannot contain a list.
    selectedLibrariesList(ctx),
    ...ctx.slot(zoteroPageSlots.sync),
    ...ctx.slot(zoteroPageSlots.editing),
    {
      type: "group",
      id: "settings_zotero_search",
      heading: m.settings_zotero_search_heading(),
      items: [
        searchIndexDefinition(ctx),
        ...(ctx.slot(
          zoteroPageSlots.search,
        ) as SettingGroupItem<SettingsKey>[]),
      ],
    },
  ];
}
