import type { ReaderConnection } from "#obsidian/reader-connection/service.ts";
import type { ReaderStatusAction } from "#obsidian/reader-connection/status.ts";
import { Stream } from "effect";
import type {
  ButtonComponent,
  Setting,
  SettingDefinitionItem,
  SettingGroupItem,
} from "obsidian";

import type { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { paintEach } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import {
  readerStatusChanges,
  readerStatusCopy,
  readerStatusDetail,
  runReaderAction,
} from "#obsidian/reader-connection/status.ts";

export function readerStatusRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_reader_status",
    name: m.settings_reader_status_name(),
    render: (setting) => renderReaderStatus(setting, ctx),
  };
}

function renderReaderStatus(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  const statusEl = createDiv({ attr: { role: "status" } });
  const desc = createFragment();
  desc.append(statusEl);
  setting.setDesc(desc);
  let actionButton: ButtonComponent | undefined;
  let action: ReaderStatusAction | null = null;
  setting.addButton((button) => {
    actionButton = button.setCta().onClick(() => {
      if (action) void ctx.tab.run(runReaderAction(ctx.app, action));
    });
  });
  return ctx.tab.mount(
    paintEach(Stream.unwrap(readerStatusChanges), (status) => {
      const copy = readerStatusCopy(status);
      statusEl.setText(readerStatusDetail(status));
      action = copy.action;
      if (action) actionButton?.setButtonText(action.label);
      actionButton?.buttonEl.toggle(action !== null);
    }),
  );
}

export function readerPageItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return [
    readerStatusRow(ctx),
    {
      id: "settings_reader_focus_annot_view",
      name: m.settings_reader_focus_annot_view_name(),
      desc: m.settings_reader_focus_annot_view_desc(),
      control: { type: "toggle", key: "reader.focus-annot-view" },
    },
    {
      id: "settings_reader_open_file_links",
      name: m.settings_reader_open_file_links_name(),
      desc: m.settings_reader_open_file_links_desc(),
      control: { type: "toggle", key: "reader.open-file-links" },
    },
    {
      id: "settings_reader_open_annotation_links",
      name: m.settings_reader_open_annotation_links_name(),
      desc: m.settings_reader_open_annotation_links_desc(),
      control: { type: "toggle", key: "reader.open-annotation-links" },
    },
  ];
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    ReaderConnection: ReaderConnection;
    ObsidianApp: ObsidianApp;
  }
}
