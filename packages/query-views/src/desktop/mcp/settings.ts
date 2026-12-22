import { Effect, Schema } from "effect";
import type { SettingDefinitionItem } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingTabContext,
  SettingsKey,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { copyToken, renewToken } from "./credentials.ts";
import { LocalMcp } from "./service.ts";

import { mcpPort } from "#obsidian/item-query/mcp-settings.ts";

class ClipboardWriteFailed extends Schema.TaggedError<
  ClipboardWriteFailed,
  { readonly brand: unique symbol }
>()("ClipboardWriteFailed", { cause: Schema.Defect() }) {}

export function mcpPage({
  tab,
  app,
}: SettingTabContext): SettingDefinitionItem<SettingsKey>[] {
  const settings = tab.sync(PluginSettings);
  const enabled = () => tab.sync(settings.current)["mcp.enabled"];
  const state = tab.sync(LocalMcp.use((mcp) => mcp.state));
  const copyRow = (
    row: { id: string; name: string; desc: string },
    copied: string,
    copy: (clipboard: Clipboard) => Promise<void>,
  ): SettingDefinitionItem<SettingsKey> => ({
    ...row,
    visible: enabled,
    render: (setting) => {
      setting.addButton((button) =>
        button.setButtonText(m.settings_mcp_copy()).onClick(() => {
          const { clipboard } = button.buttonEl.win.navigator;
          void tab.run(
            Effect.andThen(
              Effect.tryPromise({
                try: () => copy(clipboard),
                catch: (cause) => ClipboardWriteFailed.make({ cause }),
              }),
              Notifier.use((notifier) => notifier.show(copied)),
            ),
            m.settings_mcp_copy_failed(),
          );
        }),
      );
    },
  });
  const address = {
    id: "settings_mcp_address",
    name: m.settings_mcp_address_name(),
  };
  return [
    {
      type: "page",
      id: "settings_page_mcp",
      name: m.settings_mcp_name(),
      desc: m.settings_mcp_desc(),
      items: [
        {
          id: "settings_mcp_enabled",
          name: m.settings_mcp_enabled_name(),
          desc: m.settings_mcp_enabled_desc(),
          control: { type: "toggle", key: "mcp.enabled" },
        },
        {
          id: "settings_mcp_port",
          name: m.settings_mcp_port_name(),
          desc: m.settings_mcp_port_desc(),
          control: {
            type: "number",
            key: "mcp.port",
            min: 1024,
            max: 65535,
            step: 1,
            validate: (value) =>
              Schema.is(mcpPort)(value)
                ? undefined
                : m.settings_mcp_port_error(),
          },
        },
        state.kind === "serving"
          ? copyRow(
              { ...address, desc: state.url },
              m.settings_mcp_address_copied(),
              (clipboard) => clipboard.writeText(state.url),
            )
          : {
              ...address,
              desc:
                state.kind === "port-unavailable"
                  ? m.settings_mcp_address_none({ port: String(state.port) })
                  : undefined,
              visible: state.kind === "port-unavailable",
            },
        copyRow(
          {
            id: "settings_mcp_token",
            name: m.settings_mcp_token_name(),
            desc: m.settings_mcp_token_desc(),
          },
          m.settings_mcp_token_copied(),
          (clipboard) => copyToken(app.secretStorage, clipboard),
        ),
        {
          id: "settings_mcp_new_token",
          name: m.settings_mcp_new_token_name(),
          desc: m.settings_mcp_new_token_desc(),
          visible: enabled,
          render: (setting) => {
            setting.addButton((button) =>
              button
                .setButtonText(m.settings_mcp_new_token_action())
                .onClick(() => {
                  renewToken(app.secretStorage);
                  void tab.run(
                    Notifier.use((notifier) =>
                      notifier.show(m.settings_mcp_new_token_done()),
                    ),
                  );
                }),
            );
          },
        },
      ],
    },
  ];
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    LocalMcp: LocalMcp;
  }
}
