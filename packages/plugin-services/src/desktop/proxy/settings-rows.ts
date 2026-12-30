import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import { Effect } from "effect";
import type { SettingDefinitionItem } from "obsidian";

import { proxyOriginOf } from "@zotlit/obsidian-desktop/proxy.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ProxyEntry } from "./service.ts";
import { ProxySetting } from "./service.ts";

import { fileSourceActive } from "#obsidian/library-source/settings-rows.ts";

export const PROXY_CONTROLS = {
  mode: "zotlit.proxy-mode",
  address: "zotlit.proxy-address",
} as const satisfies Record<keyof ProxyEntry, string>;

const entryKeyOf = (key: string) =>
  key === PROXY_CONTROLS.mode ? "mode" : "address";

export const proxyControl = {
  claims: (key: string) =>
    key === PROXY_CONTROLS.mode || key === PROXY_CONTROLS.address,
  read: (key: string) =>
    ProxySetting.use((proxy) =>
      Effect.map(proxy.entered, (entry) => entry[entryKeyOf(key)]),
    ),
  write: (key: string, value: unknown) =>
    ProxySetting.use((proxy) => proxy.enter({ [entryKeyOf(key)]: value })),
};

export function proxyItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return [
    {
      type: "group",
      id: "settings_proxy",
      heading: m.settings_proxy_heading(),
      visible: () => !fileSourceActive(ctx),
      items: [
        {
          id: "settings_proxy_mode",
          name: m.settings_proxy_mode_name(),
          desc: m.settings_proxy_mode_desc(),
          control: {
            type: "dropdown",
            key: PROXY_CONTROLS.mode as SettingsKey,
            options: {
              system: m.settings_proxy_mode_system(),
              none: m.settings_proxy_mode_none(),
              custom: m.settings_proxy_mode_custom(),
            } satisfies Record<ProxyEntry["mode"], string>,
          },
        },
        {
          id: "settings_proxy_address",
          name: m.settings_proxy_address_name(),
          desc: m.settings_proxy_address_desc(),
          visible: () =>
            ctx.tab.sync(ProxySetting.use((proxy) => proxy.entered)).mode ===
            "custom",
          control: {
            type: "text",
            key: PROXY_CONTROLS.address as SettingsKey,
            placeholder: "http://127.0.0.1:7890",
            validate: (value) =>
              value.trim() === "" || proxyOriginOf(value) !== null
                ? undefined
                : m.settings_proxy_address_invalid(),
          },
        },
      ],
    },
  ];
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    ProxySetting: ProxySetting;
  }
}
