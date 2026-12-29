import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { layerMenus, Menus } from "./menus.ts";

import { ADDON_ID } from "#constant.ts";

let registered: Map<string, string>;
let drawn: Set<string>;

beforeEach(() => {
  registered = new Map();
  drawn = new Set();
  vi.stubGlobal("Zotero", {
    MenuManager: {
      registerMenu({ menuID, pluginID }: { menuID: string; pluginID: string }) {
        registered.set(menuID, pluginID);
        return menuID;
      },
      unregisterMenu: (menuID: string) => registered.delete(menuID),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function openMenu(): void {
  drawn = new Set(registered.keys());
}

function unregisterByPluginID(id: string): void {
  for (const [menuID, pluginID] of registered) {
    if (pluginID !== id) continue;
    registered.delete(menuID);
    drawn.delete(menuID);
  }
}

it("leaves no entry in a menu that was open before the Companion stopped", async () => {
  const companion = ManagedRuntime.make(
    Layer.effectDiscard(
      Effect.flatMap(Effect.service(Menus), (menus) =>
        menus.register({
          menuID: "zotlit-item-menu",
          target: "main/library/item",
          menus: [{ menuType: "menuitem", l10nID: "zotlit-menu-item-open" }],
        }),
      ),
    ).pipe(Layer.provide(layerMenus)),
  );
  await companion.runPromise(Effect.void);
  openMenu();
  expect(drawn).toEqual(new Set(["zotlit-item-menu"]));

  await companion.dispose();
  unregisterByPluginID(ADDON_ID);

  expect(drawn).toEqual(new Set());
});
