import type { App, MarkdownFileInfo, Menu, Plugin } from "obsidian";
import { TFile } from "obsidian";

import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  isLiteratureNote,
  itemKeyFromFrontmatter,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import type { UpdateScope } from "./types.ts";
import type { ActiveNote } from "./update-notes-view.ts";
import type { UpdateNoteAction } from "./update-single.ts";

export function addUpdateCommands(
  plugin: Pick<Plugin, "addCommand" | "app">,
  update: UpdateNoteAction,
): void {
  const add = (command: { id: string; name: string; scope: UpdateScope }) =>
    plugin.addCommand({
      id: command.id,
      name: command.name,
      checkCallback(checking) {
        const ctx = { file: plugin.app.workspace.getActiveFile() };
        return withLiteratureNote(
          plugin,
          { ctx, checking },
          (file, itemKey) => {
            void update(file, { itemKey, scope: command.scope });
          },
        );
      },
    });
  add({
    id: "update-note",
    name: m.command_update_note_name(),
    scope: "full",
  });
  add({
    id: "update-note-metadata",
    name: m.command_update_note_metadata_name(),
    scope: "metadata",
  });
}

export function addUpdateMenuItems(
  menu: Menu,
  { file, itemKey }: ActiveNote,
  update: UpdateNoteAction,
): void {
  menu.addItem((item) =>
    item
      .setSection(MENU_SECTION.action)
      .setTitle(m.command_update_note_name())
      .setIcon("refresh-cw")
      .onClick(() => {
        void update(file, { itemKey, scope: "full" });
      }),
  );
  menu.addItem((item) =>
    item
      .setSection(MENU_SECTION.action)
      .setTitle(m.command_update_note_metadata_name())
      .setIcon("file-text")
      .onClick(() => {
        void update(file, { itemKey, scope: "metadata" });
      }),
  );
}

export function literatureNoteIn(
  app: App,
  file: unknown,
): ActiveNote | undefined {
  if (!(file instanceof TFile) || !isLiteratureNote(file, app)) {
    return undefined;
  }
  const itemKey = itemKeyFromFrontmatter(app.metadataCache.getFileCache(file));
  return itemKey ? { file, itemKey } : undefined;
}

export function withLiteratureNote(
  plugin: Pick<Plugin, "app">,
  options: { ctx: Pick<MarkdownFileInfo, "file">; checking: boolean },
  run: (file: TFile, itemKey: string) => void,
): boolean {
  const note = literatureNoteIn(plugin.app, options.ctx.file);
  if (!note) return false;
  if (!options.checking) run(note.file, note.itemKey);
  return true;
}
