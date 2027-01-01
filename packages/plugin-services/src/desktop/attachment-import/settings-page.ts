import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import type { SettingDefinitionItem } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { approvedFoldersPage } from "./approved-folders.ts";

import { PluginSettings } from "#obsidian/settings/service.ts";

export function attachmentPageItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return [
    {
      id: "settings_attachment_images",
      name: m.settings_attachment_images_name(),
      desc: m.settings_attachment_images_desc(),
      control: {
        type: "dropdown",
        key: "attachment.zotero-images",
        options: {
          copy: m.settings_attachment_images_copy(),
          link: m.settings_attachment_images_link(),
        },
      },
    },
    {
      id: "settings_attachment_folder",
      name: m.settings_attachment_folder_name(),
      desc: m.settings_attachment_folder_desc(),
      visible: () =>
        ctx.tab.sync(PluginSettings.use((settings) => settings.current))[
          "attachment.zotero-images"
        ] === "copy",
      control: {
        type: "folder",
        key: "attachment.folder-path",
        defaultValue: "",
      },
    },
    approvedFoldersPage(ctx),
  ];
}
