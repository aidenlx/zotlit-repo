import type { App, Hotkey, Scope } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { keymapApp } from "#__fixtures__/keymap.ts";

export function editorApp(
  editorHotkeys: Readonly<Record<string, Hotkey[]>> = {},
): App & { scopes: Scope[] } {
  return stubService<App & { scopes: Scope[] }>("App", {
    ...keymapApp(),
    commands: stubService<App["commands"]>("Commands", {
      editorCommands: Object.fromEntries(
        Object.keys(editorHotkeys).map((id) => [
          id,
          { id, name: id, editorCallback: () => {} },
        ]),
      ),
    }),
    workspace: stubService<App["workspace"]>("Workspace", {
      trigger: () => {},
    }),
    hotkeyManager: stubService<App["hotkeyManager"]>("HotkeyManager", {
      getHotkeys: () => undefined,
      getDefaultHotkeys: (id) => editorHotkeys[id],
    }),
  });
}

export function pressSubmit(app: { scopes: Scope[] }): void {
  app.scopes
    .at(-1)
    ?.handlers?.find(
      ({ modifiers, key }) => modifiers?.join() === "Mod" && key === "Enter",
    )
    ?.func(new KeyboardEvent("keydown"));
}
