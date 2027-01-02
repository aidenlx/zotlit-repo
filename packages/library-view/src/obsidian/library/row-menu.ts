import type { Workspace } from "obsidian";
import { Menu } from "obsidian";

import {
  menuEvent,
  menuSections,
  raiseMenu,
} from "@zotlit/obsidian-kit/menu-events.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { LiteratureNotes } from "@zotlit/query-views/obsidian/query-view/table-notes.ts";
import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";

import type { ItemActions } from "./item-actions.ts";

const itemMenu = menuEvent("zotlit:item-menu", [
  "open",
  "insert",
  "clipboard",
  "zotero",
  "",
]);

const SECTION = menuSections(itemMenu);

export interface RowMenuDeps {
  actions: ItemActions;
  literatureNotes: Pick<LiteratureNotes, "find">;
  workspace: Pick<Workspace, "trigger">;
}

export function rowMenu(
  deps: RowMenuDeps,
  { indexedKey, pdf, isStandalone, hit }: PaperMenuItem,
): Menu {
  const { actions } = deps;
  const menu = new Menu();
  const openPlace = hit?.open;
  if (openPlace && hit.isWithoutFile) {
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.search_view_menu_show_passage())
        .setIcon("text-quote")
        .onClick(() => openPlace(false)),
    );
  } else if (openPlace) {
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.search_view_menu_open_place())
        .setIcon("file-text")
        .onClick(() => openPlace(false)),
    );
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.search_view_menu_open_place_right())
        .setIcon("separator-vertical")
        .onClick(() => openPlace("split")),
    );
  } else if (pdf) {
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.library_view_menu_open_pdf())
        .setIcon("file-text")
        .onClick(() => actions.openPdf(indexedKey, false)),
    );
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.library_view_menu_open_pdf_right())
        .setIcon("separator-vertical")
        .onClick(() => actions.openPdf(indexedKey, "split")),
    );
  }
  const hasNote = deps.literatureNotes.find(indexedKey) !== null;
  menu.addItem((item) =>
    item
      .setSection(SECTION.open)
      .setTitle(
        hasNote
          ? m.library_view_menu_open_note()
          : m.library_view_menu_write_note(),
      )
      .setIcon(hasNote ? "notebook-pen" : "file-plus")
      .onClick(() => actions.openNote(indexedKey, false)),
  );
  if (isStandalone && pdf)
    menu.addItem((item) =>
      item
        .setSection(SECTION.open)
        .setTitle(m.paper_details_modal_title())
        .setIcon("file-pen-line")
        .onClick(() => actions.completePaperDetails(indexedKey)),
    );
  if (!isStandalone)
    menu.addItem((item) =>
      item
        .setSection(SECTION.insert)
        .setTitle(m.library_view_menu_insert_citation())
        .setIcon("quote")
        .onClick(() => actions.insertCitation(indexedKey)),
    );
  const link = hit?.link;
  if (link)
    menu.addItem((item) =>
      item
        .setSection(SECTION.clipboard)
        .setTitle(m.search_view_menu_copy_link())
        .setIcon("link")
        .onClick(() => actions.copyLink(link)),
    );
  if (!isStandalone)
    menu.addItem((item) =>
      item
        .setSection(SECTION.clipboard)
        .setTitle(m.graph_citations_menu_copy_citekey())
        .setIcon("copy")
        .onClick(() => actions.copyCitationKey(indexedKey)),
    );
  menu.addItem((item) =>
    item
      .setSection(SECTION.zotero)
      .setTitle(m.library_view_menu_show_in_zotero())
      .setIcon("external-link")
      .onClick(() => actions.showInZotero(indexedKey)),
  );
  raiseMenu(menu, {
    workspace: deps.workspace,
    event: itemMenu,
    info: {
      source: "library-view",
      indexedKey,
      isWithoutFile: hit?.isWithoutFile,
    },
  });
  return menu;
}

declare module "@zotlit/obsidian-kit/menu-events.ts" {
  interface ZotLitMenuEvents {
    "zotlit:item-menu": {
      source: "library-view";
      indexedKey: string;
      /** True for a match in a PDF whose file this device cannot get. */
      isWithoutFile?: boolean | undefined;
    };
  }
}
