import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(id: string): Promise<string> {
      return Promise.resolve(id);
    }
  };
});

import { Effect, Layer, ManagedRuntime } from "effect";

import { layerMenuKit } from "./__fixtures__/menu-kit.ts";
import { layerCompanionMenus } from "./index.ts";

type MenuData = _ZoteroTypes.MenuManager.MenuData<unknown>;

const messages = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../../messages/en.json"),
    "utf8",
  ),
) as { zotero: Record<string, unknown> };

function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    key === "declarations" || key === "selectors" ? [] : texts(child),
  );
}

function englishLabels(l10nID: string): string[] {
  const key = l10nID.replace(/^zotlit-/, "").replaceAll("-", "_");
  const message = messages.zotero[key];
  if (message === undefined)
    throw new Error(`no English message for ${l10nID}`);
  return texts(message);
}

function submenuEntries(menus: readonly MenuData[] | undefined): MenuData[] {
  return (menus ?? []).flatMap((menu) =>
    menu.menuType === "submenu"
      ? [...(menu.menus ?? []), ...submenuEntries(menu.menus)]
      : [],
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("names no entry of a ZotLit submenu 'in Obsidian', since the submenu scopes it", async () => {
  const registered: MenuData[] = [];
  vi.stubGlobal("Zotero", {
    MenuManager: {
      registerMenu(options: { menus: MenuData[] }) {
        registered.push(...options.menus);
        return "menu-id";
      },
      unregisterMenu() {},
    },
    Reader: {
      registerEventListener() {},
      unregisterEventListener() {},
    },
  });
  await using runtime = ManagedRuntime.make(
    layerCompanionMenus.pipe(Layer.provide(layerMenuKit)),
  );
  await runtime.runPromise(Effect.void);

  const entries = submenuEntries(registered).flatMap(({ l10nID }) =>
    l10nID === undefined
      ? []
      : englishLabels(l10nID).map((label) => ({ l10nID, label })),
  );

  expect(entries.length).toBeGreaterThan(0);
  expect(entries.filter(({ label }) => /\bin Obsidian\b/i.test(label))).toEqual(
    [],
  );
});
