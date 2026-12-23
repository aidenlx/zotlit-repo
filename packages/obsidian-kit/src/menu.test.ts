import { beforeEach, describe, expect, it } from "vitest";

import {
  menuAfterStillDrag,
  showMenuAtButton,
  showMenuFromGesture,
} from "./menu.ts";

// @vitest-environment happy-dom
import { Menu, setMockPlatform } from "#__mocks__/obsidian.ts";

function trigger(rect: {
  x: number;
  y: number;
  width: number;
  height: number;
}) {
  const el = document.createElement("button");
  document.body.append(el);
  el.getBoundingClientRect = () =>
    ({
      x: rect.x,
      y: rect.y,
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
    }) as DOMRect;
  return el;
}

const BUTTON = { x: 788, y: 48, width: 42, height: 24 };

beforeEach(() => {
  Menu.instances.length = 0;
  document.body.replaceChildren();
});

describe("showMenuAtButton", () => {
  it("opens under the trigger, not wherever a pointer happened to be", () => {
    const el = trigger(BUTTON);
    const menu = new Menu();

    showMenuAtButton(menu as never, el);

    expect(menu.position).toStrictEqual({
      x: BUTTON.x,
      y: BUTTON.y + BUTTON.height,
      width: BUTTON.width,
      overlap: true,
      left: false,
    });
  });

  it("leaves a second press to close the menu, rather than reopening it", () => {
    const el = trigger(BUTTON);
    el.addClass("has-active-menu");
    const menu = new Menu();

    showMenuAtButton(menu as never, el);

    expect(menu.position).toBeNull();
    expect(menu.parentEl).toBeNull();
  });
});

describe("showMenuFromGesture", () => {
  const UNDER_BUTTON = {
    x: BUTTON.x,
    y: BUTTON.y + BUTTON.height,
    width: BUTTON.width,
    overlap: true,
    left: false,
  };

  it("opens a right-click's menu at the pointer", () => {
    const menu = new Menu();
    const event = new MouseEvent("contextmenu", { clientX: 12, clientY: 34 });

    showMenuFromGesture(menu as never, trigger(BUTTON), event);

    expect(menu.mouseEvent).toBe(event);
    expect(menu.position).toBeNull();
  });

  it("opens a left click's menu under its control, not at the pointer", () => {
    const menu = new Menu();
    const event = new MouseEvent("click", { clientX: 12, clientY: 34 });

    showMenuFromGesture(menu as never, trigger(BUTTON), event);

    expect(menu.mouseEvent).toBeNull();
    expect(menu.position).toStrictEqual(UNDER_BUTTON);
  });

  it("opens the menu of the context-menu key under its control, as that key carries no pointer", () => {
    const menu = new Menu();
    const event = new MouseEvent("contextmenu", { clientX: 0, clientY: 0 });

    showMenuFromGesture(menu as never, trigger(BUTTON), event);

    expect(menu.position).toStrictEqual(UNDER_BUTTON);
  });
});

describe("menuAfterStillDrag", () => {
  const press = (isIosApp: boolean, movedTo: number[], fingersLeft = [0]) => {
    setMockPlatform({ isIosApp });
    const el = trigger(BUTTON);
    const opened: number[][] = [];
    el.addEventListener("contextmenu", (event) => {
      opened.push([event.clientX, event.clientY]);
    });
    el.addEventListener("dragstart", (event) => menuAfterStillDrag(event));
    const drag = (type: string, clientX: number) =>
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          view: window,
          clientX,
          clientY: 60,
        }),
      );
    drag("dragstart", 800);
    for (const x of movedTo) drag("dragover", x);
    for (const touches of fingersLeft)
      el.dispatchEvent(
        Object.assign(new Event("touchend", { bubbles: true }), {
          touches: Array.from({ length: touches }),
        }),
      );
    drag("dragend", 800);
    return opened;
  };

  it("opens the menu of the pressed element on iOS when the finger lifts where the drag began", () => {
    expect(press(true, [802])).toEqual([[800, 60]]);
  });

  it("waits while another finger lifts and the first one holds the element", () => {
    expect(press(true, [802], [1])).toEqual([]);
  });

  it("leaves a drag that moved, and the long press of another platform, alone", () => {
    expect(press(true, [802, 840, 800])).toEqual([]);
    expect(press(false, [])).toEqual([]);
  });
});
