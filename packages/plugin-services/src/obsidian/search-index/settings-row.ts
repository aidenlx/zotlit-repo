import type { SearchAction } from "#obsidian/item-lookup/guidance.ts";
import type { SearchState } from "#obsidian/item-lookup/search-state.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import type { SettingTabShape } from "#obsidian/setting-tab/effect-tab.ts";
import { Effect } from "effect";
import type { ButtonComponent, Setting, SettingDefinition } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { searchGuidance } from "#obsidian/item-lookup/guidance.ts";
import { SEARCH_INDEX_ROW } from "#obsidian/item-lookup/search-component.ts";
import { ItemLookup } from "#obsidian/item-lookup/service.ts";
import { paintEach } from "#obsidian/setting-tab/effect-tab.ts";

export interface SearchIndexLine {
  readonly text: string;
  readonly action: SearchAction | null;
}

export function searchIndexLine(state: SearchState): SearchIndexLine {
  if (state._tag === "Ready")
    return { text: m.settings_search_index_ready(), action: null };
  if (state._tag === "AwaitingCopy")
    return { text: m.settings_search_index_waits_for_download(), action: null };
  if (state._tag === "Incomplete")
    return {
      text: m.settings_resource_pack_status_restart({ detail: state.problem }),
      action: null,
    };
  const guidance = searchGuidance(state);
  if (guidance === null)
    return { text: m.settings_search_index_checking(), action: null };
  const { action } = guidance;
  return {
    text: guidance.text,
    action:
      action?.target.kind === "setting" &&
      action.target.row === SEARCH_INDEX_ROW
        ? null
        : action,
  };
}

export function searchIndexDefinition(
  ctx: SettingTabContext,
): SettingDefinition<SettingsKey> {
  return {
    id: SEARCH_INDEX_ROW,
    name: m.settings_search_index_name(),
    desc: m.settings_search_index_desc(),
    render: (setting) => renderSearchIndex(setting, ctx.tab),
  };
}

function renderSearchIndex(setting: Setting, tab: SettingTabShape): () => void {
  const statusEl = createDiv({
    attr: { role: "status" },
    text: m.settings_search_index_checking(),
  });
  const desc = createFragment();
  desc.append(m.settings_search_index_desc(), statusEl);
  setting.setDesc(desc);
  let shown: SearchAction | null = null;
  let open: ((action: SearchAction) => void) | null = null;
  let button: ButtonComponent | null = null;
  setting.addButton((component) => {
    button = component;
    component.buttonEl.hidden = true;
    component.onClick(() => {
      if (shown !== null) open?.(shown);
    });
  });
  return tab.mount(
    Effect.gen(function* () {
      const lookup = yield* ItemLookup;
      open = (action) => {
        tab.sync(lookup.open(action.target));
      };
      yield* paintEach(lookup.stateChanges, (state) => {
        const line = searchIndexLine(state);
        shown = line.action;
        statusEl.setText(line.text);
        if (button === null) return;
        button.buttonEl.hidden = line.action === null;
        if (line.action !== null) button.setButtonText(line.action.label);
      });
    }),
  );
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    ItemLookup: ItemLookup;
  }
}
