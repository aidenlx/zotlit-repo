import type { Menu } from "obsidian";

import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";

export type MenuAlign = "start" | "end";

const ACTIVE_MENU_CLASS = "has-active-menu";

export interface MenuAnchor {
  rect: DOMRectReadOnly;
  doc?: Document;
}

export function hasActiveMenu(el: HTMLElement): boolean {
  return (
    el.hasClass(ACTIVE_MENU_CLASS) ||
    el.querySelector(`.${ACTIVE_MENU_CLASS}`) !== null
  );
}

export function showMenuAtBox(
  menu: Menu,
  anchor: MenuAnchor,
  align: MenuAlign = "start",
): void {
  placeMenu(menu, anchor, align);
}

export function showMenuAtButton(
  menu: Menu,
  trigger: HTMLElement,
  align: MenuAlign = "start",
): void {
  if (trigger.hasClass(ACTIVE_MENU_CLASS)) return;
  menu.setParentElement(trigger);
  placeMenu(
    menu,
    { rect: trigger.getBoundingClientRect(), doc: trigger.doc },
    align,
  );
}

/** After the menu closes with nothing that took the focus, as on Escape, the focus goes back to where it was when the menu opened, else to the control that opened it. Call it before the menu shows. */
export function focusBackOnHide(menu: Menu, trigger: HTMLElement): void {
  const doc = trigger.doc;
  const before = doc.activeElement;
  const back =
    before?.instanceOf(HTMLElement) && before !== doc.body ? before : trigger;
  menu.onHide(() => {
    void yieldToMain().then(() => {
      const active = doc.activeElement;
      if (back.isConnected && (active === null || active === doc.body))
        back.focus();
    });
  });
}

/** Shows a menu from the gesture that opened it: at the pointer for a right-click, and under the trigger for a click or a key, whose clientX and clientY are 0. */
export function showMenuFromGesture(
  menu: Menu,
  trigger: HTMLElement,
  event: MouseEvent | null,
): void {
  if (
    event?.type === "contextmenu" &&
    (event.clientX !== 0 || event.clientY !== 0)
  ) {
    menu.setParentElement(trigger).showAtMouseEvent(event);
    return;
  }
  showMenuAtButton(menu, trigger);
}

function placeMenu(menu: Menu, anchor: MenuAnchor, align: MenuAlign): void {
  const { rect } = anchor;
  menu.showAtPosition(
    {
      x: rect.x,
      y: rect.bottom,
      width: rect.width,
      overlap: true,
      left: align === "end",
    },
    anchor.doc,
  );
}
