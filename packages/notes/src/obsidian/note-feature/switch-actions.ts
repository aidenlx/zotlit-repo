import type { Plugin } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  isLiteratureNote,
  itemKeyFromFrontmatter,
  noteKeyFromFrontmatter,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import type { SwitchProfileAction } from "./switch-view.ts";

export function addSwitchProfileActions(
  plugin: Pick<Plugin, "addCommand" | "registerEvent" | "app">,
  switchProfile: SwitchProfileAction,
): void {
  const { app } = plugin;
  plugin.registerEvent(
    app.workspace.on("zotlit:switch-profile", ({ path }) => {
      const file = app.vault.getFileByPath(path);
      if (!file) return;
      const cache = app.metadataCache.getFileCache(file);
      if (itemKeyFromFrontmatter(cache) || noteKeyFromFrontmatter(cache))
        void switchProfile(file);
    }),
  );
  plugin.addCommand({
    id: "switch-literature-note-profile",
    name: m.command_switch_literature_note_profile_name(),
    checkCallback(checking) {
      const file = app.workspace.getActiveFile();
      if (!file || !isLiteratureNote(file, app)) return false;
      if (!checking) void switchProfile(file);
      return true;
    },
  });
}
