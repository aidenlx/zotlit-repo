import type { Menu } from "obsidian";
import { Platform } from "obsidian";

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

/** After the menu closes on Escape, or with nothing that took the focus, the focus goes to `back`: on Escape also when the focus went elsewhere as the menu closed. Call it before the menu shows. */
export function focusBackOnHide(menu: Menu, back: HTMLElement): void {
  const { doc } = back;
  let escaped = false;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") escaped = true;
  };
  // Obsidian hides the menu in its own capture listener of the window, before this one runs, so the listener stays until the focus check.
  doc.win.addEventListener("keydown", onKey, true);
  menu.onHide(() => {
    void yieldToMain().then(() => {
      doc.win.removeEventListener("keydown", onKey, true);
      const active = doc.activeElement;
      if (
        back.isConnected &&
        (escaped || active === null || active === doc.body)
      )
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

const STILL_PX = 5;

/** Opens the menu of a draggable element or a link after a long press on iOS. iOS turns that press into a drag, and the drag stops the timer with which Obsidian opens the menu. Call it from `dragstart`: when the finger lifts where the drag began, the element gets its `contextmenu`, as Obsidian does for its own rows. */
export function menuAfterStillDrag(start: DragEvent): void {
  const { target, view, clientX, clientY } = start;
  if (!Platform.isIosApp || !target || !view) return;
  const ended = new AbortController();
  const { signal } = ended;
  view.addEventListener(
    "dragover",
    (event) => {
      if (
        Math.abs(event.clientX - clientX) > STILL_PX ||
        Math.abs(event.clientY - clientY) > STILL_PX
      )
        ended.abort();
    },
    { signal, capture: true },
  );
  view.addEventListener("dragend", () => ended.abort(), { signal });
  view.addEventListener(
    "touchend",
    () => {
      ended.abort();
      target.dispatchEvent(
        new MouseEvent("contextmenu", {
          view,
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
        }),
      );
    },
    { signal },
  );
}
