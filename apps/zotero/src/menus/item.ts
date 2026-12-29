import type { Clipboard } from "#kit/clipboard.ts";
import type { LibraryMenuContext } from "#kit/menus.ts";
import { Effect, Layer } from "effect";

import type { ImportMode, ProtocolAction, UpdateScope } from "@zotlit/protocol";
import { withLogCategory } from "@zotlit/shared/logging";

import { commandRunner } from "./command.ts";
import { copyObjectKeys } from "./copy-key.ts";
import { ObsidianLinks } from "./obsidian.ts";

import { Library } from "#kit/library.ts";
import { getLogger } from "#kit/log.ts";
import { Menus } from "#kit/menus.ts";
import { l10nArgs } from "#lib/l10n.ts";

const logger = getLogger(["zotlit", "zotero", "menus", "item"]);

const MENU_ID = "zotlit-item-menu";

function allItems(context: LibraryMenuContext): Zotero.Item[] {
  return context.items ?? [];
}

function regularItems(context: LibraryMenuContext): Zotero.Item[] {
  return allItems(context).filter((item) => item.isRegularItem());
}

function noteItems(context: LibraryMenuContext): Zotero.Item[] {
  return allItems(context).filter((item) => item.isNote());
}

function regularItemsWithChildNotes(
  context: LibraryMenuContext,
): Zotero.Item[] {
  return regularItems(context).filter((item) => item.getNotes().length > 0);
}

type SelectedObjectKind =
  | "attachment"
  | "childNote"
  | "item"
  | "mixed"
  | "note";

function kindOf(item: Zotero.Item): SelectedObjectKind {
  if (item.isAttachment()) return "attachment";
  if (item.isNote()) return item.isTopLevelItem() ? "note" : "childNote";
  return "item";
}

function selectedKind(items: Zotero.Item[]): SelectedObjectKind {
  const kinds = new Set(items.map(kindOf));
  return kinds.size === 1 ? [...kinds][0]! : "mixed";
}

function pdfOpenableItem(
  library: Library["Service"],
  context: LibraryMenuContext,
): Zotero.Item | null {
  const items = allItems(context);
  if (items.length !== 1) return null;
  const item = items[0]!;
  if (item.isAttachment()) return item.isPDFAttachment() ? item : null;
  const children = library.items(item.getAttachments());
  return children.some((child) => child.isPDFAttachment()) ? item : null;
}

function submenuHasEntries(context: LibraryMenuContext): boolean {
  return regularItems(context).length >= 1 || noteItems(context).length >= 1;
}

function onShowing(action: ProtocolAction) {
  return (_event: Event, context: LibraryMenuContext): void => {
    const count = regularItems(context).length;
    if (action === "open") {
      context.setVisible(count === 1);
      return;
    }
    context.setVisible(count >= 1);
    context.setL10nArgs(l10nArgs("zotlit-menu-item-update", { count }));
  };
}

export const layerItemMenu = Layer.effectDiscard(
  Effect.gen(function* () {
    const menus = yield* Menus;
    const library = yield* Library;
    const links = yield* ObsidianLinks;
    const run = yield* commandRunner<Clipboard | Library>();

    const importNotes = (items: Zotero.Item[], mode: ImportMode) =>
      items.length === 1
        ? links.importNote(items[0]!.id, mode)
        : links.importNotes(
            items.map((item) => item.id),
            mode,
          );

    const onCommand =
      (action: ProtocolAction, scope?: UpdateScope) =>
      (_event: Event, context: LibraryMenuContext): void => {
        const items = regularItems(context);
        if (items.length === 0) {
          logger.debug("library-item menu invoked with no regular items", {
            action,
            scope,
          });
          return;
        }
        run(
          action === "update" && items.length > 1
            ? links.updateMany(items, scope)
            : Effect.forEach(items, (item) => links.open(action, item, scope), {
                concurrency: 1,
                discard: true,
              }),
        );
      };

    yield* Effect.logDebug("registering library-item menu").pipe(
      Effect.annotateLogs({ menuID: MENU_ID }),
    );
    yield* Effect.addFinalizer(() =>
      Effect.logDebug("unregistering library-item menu"),
    );
    yield* menus.register({
      menuID: MENU_ID,
      target: "main/library/item",
      menus: [
        {
          menuType: "menuitem",
          l10nID: "zotlit-menu-item-open",
          onShowing: onShowing("open"),
          onCommand: onCommand("open"),
        },
        {
          menuType: "menuitem",
          l10nID: "zotlit-menu-item-open-pdf",
          onShowing(_event: Event, context: LibraryMenuContext): void {
            context.setVisible(pdfOpenableItem(library, context) !== null);
          },
          onCommand(_event: Event, context: LibraryMenuContext): void {
            const item = pdfOpenableItem(library, context);
            if (item === null) return;
            run(links.openAttachment(item));
          },
        },
        {
          menuType: "menuitem",
          l10nID: "zotlit-menu-item-copy-key",
          onShowing(_event: Event, context: LibraryMenuContext): void {
            const items = allItems(context);
            context.setVisible(items.length >= 1);
            context.setL10nArgs(
              l10nArgs("zotlit-menu-item-copy-key", {
                count: items.length,
                kind: selectedKind(items),
              }),
            );
          },
          onCommand(_event: Event, context: LibraryMenuContext): void {
            const items = allItems(context);
            if (items.length === 0) return;
            run(copyObjectKeys(items));
          },
        },
        {
          menuType: "submenu",
          l10nID: "zotlit-menu-submenu",
          onShowing(_event: Event, context: LibraryMenuContext): void {
            context.setVisible(allItems(context).length >= 1);
            context.setEnabled(submenuHasEntries(context));
          },
          menus: [
            {
              menuType: "menuitem",
              l10nID: "zotlit-menu-item-update",
              onShowing: onShowing("update"),
              onCommand: onCommand("update"),
            },
            {
              menuType: "menuitem",
              l10nID: "zotlit-menu-item-update-metadata",
              onShowing: onShowing("update"),
              onCommand: onCommand("update", "metadata"),
            },
            {
              menuType: "menuitem",
              l10nID: "zotlit-menu-item-import-child-notes",
              onShowing(_event: Event, context: LibraryMenuContext): void {
                context.setVisible(
                  regularItemsWithChildNotes(context).length >= 1,
                );
              },
              onCommand(_event: Event, context: LibraryMenuContext): void {
                const items = regularItemsWithChildNotes(context);
                if (items.length === 0) return;
                run(importNotes(items, "child"));
              },
            },
            {
              menuType: "menuitem",
              l10nID: "zotlit-menu-item-import-notes",
              onShowing(_event: Event, context: LibraryMenuContext): void {
                const items = noteItems(context);
                context.setVisible(items.length >= 1);
                context.setL10nArgs(JSON.stringify({ count: items.length }));
              },
              onCommand(_event: Event, context: LibraryMenuContext): void {
                const items = noteItems(context);
                if (items.length === 0) return;
                run(importNotes(items, "note"));
              },
            },
            {
              menuType: "menuitem",
              l10nID: "zotlit-menu-item-explore",
              onShowing(_event: Event, context: LibraryMenuContext): void {
                context.setVisible(regularItems(context).length === 1);
              },
              onCommand(_event: Event, context: LibraryMenuContext): void {
                const items = regularItems(context);
                if (items.length !== 1) return;
                run(links.explore(items[0]!));
              },
            },
          ],
        },
      ],
    });
    yield* Effect.logDebug("registered library-item menu");
  }).pipe(withLogCategory("menus", "item")),
);
