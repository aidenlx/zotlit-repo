import type { App, Plugin } from "obsidian";

import type { LiteratureNoteAttachmentsHandle } from "@zotlit/annotations/obsidian/attachment-open/handle.ts";
import type { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ItemLookupHandle } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { QuickSwitchModal } from "./modal.ts";
import type { NoteResultDeps } from "./result-actions.ts";

export interface QuickSwitchDeps extends NoteResultDeps {
  app: App;
  attachments: LiteratureNoteAttachmentsHandle;
  lookup: ItemLookupHandle;
  settings: Pick<PluginSettings["Service"], "current">;
  bridge: Pick<EffectBridge, "runSync" | "runAndForget">;
  opener: Pick<TargetOpener["Service"], "open">;
  showInLibrary: (indexedKey: string) => Promise<void>;
}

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
