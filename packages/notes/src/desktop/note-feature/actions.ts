import type {
  App,
  MarkdownFileInfo,
  MarkdownView,
  Menu,
  Plugin,
} from "obsidian";
import { TFile } from "obsidian";

import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  FileMenuContext,
  FileMenuSegment,
} from "@zotlit/plugin-services/obsidian/file-menu.ts";
import {
  isLiteratureNote,
  itemKeyFromFrontmatter,
  noteKeyFromFrontmatter,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import type { NoteActions } from "./actions-handle.ts";

import {
  addUpdateCommands,
  addUpdateMenuItems,
  literatureNoteIn,
  withLiteratureNote,
} from "#obsidian/note-feature/update-actions.ts";

interface NoteFeatureActionDeps {
  app: App;
  noteActions: NoteActions;
  importChildNotes: (indexedKey: string) => void;
}

export function addNoteFeatureActions(
  plugin: Pick<Plugin, "addCommand" | "registerEvent"> & {
    app: Plugin["app"];
  },
  deps: NoteFeatureActionDeps,
): void {
  plugin.registerEvent(
    deps.app.workspace.on("zotlit:switch-profile", ({ path }) => {
      const file = deps.app.vault.getFileByPath(path);
      if (!file) return;
      const cache = deps.app.metadataCache.getFileCache(file);
      if (itemKeyFromFrontmatter(cache) || noteKeyFromFrontmatter(cache))
        void deps.noteActions.switchProfile(file);
    }),
  );

  plugin.addCommand({
    id: "update-notes",
    name: m.command_update_notes_name(),
    callback() {
      void deps.noteActions.updateNotes(
        literatureNoteIn(deps.app, deps.app.workspace.getActiveFile()),
      );
    },
  });
  addUpdateCommands(plugin, deps.noteActions.updateNote);

  plugin.addCommand({
    id: "switch-literature-note-profile",
    name: m.command_switch_literature_note_profile_name(),
    checkCallback(checking) {
      const file = deps.app.workspace.getActiveFile();
      if (!file || !isLiteratureNote(file, deps.app)) return false;
      if (!checking) void deps.noteActions.switchProfile(file);
      return true;
    },
  });

  plugin.addCommand({
    id: "overwrite-note",
    name: m.command_overwrite_note_name(),
    editorCheckCallback(checking, _editor, ctx) {
      return withLiteratureNote(plugin, { ctx, checking }, (file, itemKey) => {
        void deps.noteActions.overwriteNote(file, itemKey);
      });
    },
  });

  plugin.addCommand({
    id: "reimport-note",
    name: m.command_reimport_note_name(),
    editorCheckCallback(checking, _editor, ctx) {
      return withImportedNote(plugin, { ctx, checking }, (file, noteKey) => {
        void deps.noteActions.reimportNote(file, noteKey);
      });
    },
  });

  plugin.addCommand({
    id: "update-all-notes",
    name: m.command_update_all_notes_name(),
    callback() {
      void deps.noteActions.updateAll();
    },
  });
}

export function noteFeatureFileMenu(
  deps: NoteFeatureActionDeps,
): FileMenuSegment {
  return (menu, ctx) => buildFileMenu(menu, ctx, deps);
}

function buildFileMenu(
  menu: Menu,
  { file, itemKey, noteKey }: FileMenuContext,
  deps: NoteFeatureActionDeps,
): void {
  if (itemKey) {
    addUpdateMenuItems(menu, { file, itemKey }, deps.noteActions.updateNote);
    menu.addItem((item) =>
      item
        .setSection(MENU_SECTION.danger)
        .setTitle(m.command_overwrite_note_name())
        .setWarning(true)
        .setIcon("file-x")
        .onClick(() => {
          void deps.noteActions.overwriteNote(file, itemKey);
        }),
    );
    menu.addItem((item) =>
      item
        .setSection(MENU_SECTION.action)
        .setTitle(m.command_import_child_notes_name())
        .setIcon("download")
        .onClick(() => {
          deps.importChildNotes(itemKey);
        }),
    );
    return;
  }
  if (noteKey) {
    menu.addItem((item) =>
      item
        .setSection(MENU_SECTION.danger)
        .setTitle(m.command_reimport_note_name())
        .setWarning(true)
        .setIcon("refresh-cw")
        .onClick(() => {
          void deps.noteActions.reimportNote(file, noteKey);
        }),
    );
  }
}

function withImportedNote(
  plugin: Pick<Plugin, "app">,
  options: { ctx: MarkdownView | MarkdownFileInfo; checking: boolean },
  run: (file: TFile, noteKey: string) => void,
): boolean {
  const file = options.ctx.file;
  if (!(file instanceof TFile)) return false;
  const noteKey = noteKeyFromFrontmatter(
    plugin.app.metadataCache.getFileCache(file),
  );
  if (!noteKey) return false;
  if (!options.checking) run(file, noteKey);
  return true;
}
