import type { LaunchError } from "#kit/launcher.ts";
import type { LibraryMenuContext } from "#kit/menus.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import type { RowScope } from "./collection-scope.ts";
import { contextScope } from "./collection-scope.ts";
import { commandRunner } from "./command.ts";
import { ObsidianLinks } from "./obsidian.ts";

import { Library } from "#kit/library.ts";
import { Menus } from "#kit/menus.ts";

const MENU_ID = "zotlit-collection-menu";

export const layerCollectionMenu = Layer.effectDiscard(
  Effect.gen(function* () {
    const menus = yield* Menus;
    const library = yield* Library;
    const links = yield* ObsidianLinks;
    const run = yield* commandRunner();

    const scopedMenuItem = (
      l10nID: FluentMessageId,
      command: (scope: RowScope) => Effect.Effect<void, LaunchError>,
    ) => ({
      menuType: "menuitem" as const,
      l10nID,
      onCommand(_event: Event, context: LibraryMenuContext): void {
        const scope = contextScope(library, context);
        if (scope) run(command(scope));
      },
    });

    yield* Effect.logDebug("registering collection menu").pipe(
      Effect.annotateLogs({ menuID: MENU_ID }),
    );
    yield* Effect.addFinalizer(() =>
      Effect.logDebug("unregistering collection menu"),
    );
    yield* menus.register({
      menuID: MENU_ID,
      target: "main/library/collection",
      menus: [
        {
          menuType: "submenu",
          l10nID: "zotlit-menu-submenu",
          onShowing(_event, context) {
            context.setVisible(contextScope(library, context) !== null);
          },
          menus: [
            scopedMenuItem(
              "zotlit-menu-collection-update-all",
              links.updateAll,
            ),
            scopedMenuItem(
              "zotlit-menu-collection-import-all-notes",
              links.importAllNotes,
            ),
          ],
        },
      ],
    });
    yield* Effect.logDebug("registered collection menu");
  }).pipe(withLogCategory("menus", "collection")),
);
