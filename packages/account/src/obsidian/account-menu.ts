import type { AccountMenu, AccountMenuAction } from "#core/sign-in-model.ts";
import { Menu } from "obsidian";

import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";

export function showAccountMenu(
  anchor: HTMLElement,
  { lines, items }: AccountMenu,
  run: (action: AccountMenuAction) => void,
): void {
  const menu = new Menu();
  for (const line of lines)
    menu.addItem((item) => item.setTitle(line).setIsLabel(true));
  menu.addSeparator();
  for (const { kind, label, icon } of items)
    menu.addItem((item) =>
      item
        .setTitle(label)
        .setIcon(icon)
        .setWarning(kind === "sign-out")
        .onClick(() => run(kind)),
    );
  showMenuAtButton(menu, anchor, "end");
}
