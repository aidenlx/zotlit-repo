import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import { Effect } from "effect";
import type { SettingDefinition } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type { SearchTokenizerStatus } from "./service.ts";
import { SearchTokenizer } from "./service.ts";

import { SEARCH_COMPONENT_ROW } from "#obsidian/item-lookup/search-component.ts";

function statusText(status: SearchTokenizerStatus): string {
  switch (status.kind) {
    case "ready":
      return m.settings_search_tokenizer_ready();
    case "unsupported-platform":
      return m.settings_search_tokenizer_unsupported({
        platform: status.platform,
      });
    case "failed":
      return m.settings_resource_pack_status_failed({ detail: status.detail });
  }
}

export function searchTokenizerDefinition({
  tab,
}: SettingTabContext): SettingDefinition<SettingsKey> {
  return {
    id: SEARCH_COMPONENT_ROW,
    name: m.settings_search_tokenizer_name(),
    desc: m.settings_search_tokenizer_desc(),
    render: (setting) => {
      const statusEl = createDiv({ attr: { role: "status" } });
      const desc = createFragment();
      desc.append(m.settings_search_tokenizer_desc(), statusEl);
      setting.setDesc(desc);
      return tab.mount(
        Effect.flatMap(SearchTokenizer, ({ status }) =>
          Effect.map(status, (now) => {
            statusEl.setText(statusText(now));
          }),
        ),
      );
    },
  };
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    SearchTokenizer: SearchTokenizer;
  }
}
