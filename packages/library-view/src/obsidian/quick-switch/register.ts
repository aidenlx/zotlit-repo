import type { Plugin } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ItemSearchDeps } from "@zotlit/plugin-services/obsidian/item-lookup/search-modal.ts";

import { QuickSwitchModal } from "./modal.ts";
import type { ResultPorts } from "./result-actions.ts";

export type QuickSwitchDeps = ItemSearchDeps & ResultPorts;

export function registerQuickSwitch(
  plugin: Pick<Plugin, "addCommand">,
  deps: QuickSwitchDeps,
): void {
  plugin.addCommand({
    id: "note-quick-switcher",
    name: m.command_open_lit_note_name(),
    callback: () => {
      openQuickSwitch(deps);
    },
  });
}

export function openQuickSwitch(deps: QuickSwitchDeps): QuickSwitchModal {
  const modal = new QuickSwitchModal(deps);
  modal.open();
  return modal;
}
