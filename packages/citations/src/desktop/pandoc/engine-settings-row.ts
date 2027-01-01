import type { SettingDefinitionGroup } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { packBinaryDefinition } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { PandocEngine } from "#obsidian/pandoc/service.ts";

const PANDOC_SOURCE = "https://github.com/aidenlx/pandoc-zotlit";

export function pandocExportDefinition(
  ctx: SettingTabContext,
): SettingDefinitionGroup<SettingsKey> {
  return {
    type: "group",
    id: "settings_citation_export",
    heading: m.settings_citation_export_heading(),
    items: [
      packBinaryDefinition(ctx.tab, PandocEngine, {
        id: "settings_citation_engine",
        name: m.settings_citation_engine_name(),
        desc: m.settings_citation_engine_desc(),
        fallback: m.settings_citation_engine_fallback(),
        licence: {
          text: m.settings_citation_engine_licence(),
          source: {
            text: m.settings_citation_engine_source(),
            url: PANDOC_SOURCE,
          },
        },
      }),
    ],
  };
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PandocEngine: PandocEngine;
  }
}
