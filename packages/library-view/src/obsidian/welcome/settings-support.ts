import type { SettingDefinition, SettingDefinitionGroup } from "obsidian";

import { communityUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingsKey } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { BUG_REPORT } from "./links.ts";

export function supportGroup(): SettingDefinitionGroup<SettingsKey> {
  return { type: "group", id: "settings_support", items: supportItems() };
}

export function supportItems(): SettingDefinition<SettingsKey>[] {
  return [
    {
      id: "settings_resources_help",
      name: m.settings_resources_help_name(),
      desc: m.settings_resources_help_desc(),
      render: (setting) => {
        setting.addButton((btn) =>
          btn
            .setButtonText(m.settings_resources_help_button())
            .onClick(() => window.open(communityUrl())),
        );
      },
    },
    {
      id: "settings_resources_bug_report",
      name: m.settings_resources_bug_report_name(),
      desc: m.settings_resources_bug_report_desc(),
      render: (setting) => {
        setting.addButton((btn) =>
          btn
            .setButtonText(m.settings_resources_bug_report_button())
            .onClick(() => window.open(BUG_REPORT)),
        );
      },
    },
  ];
}
