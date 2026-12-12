import { beforeEach, describe, expect, it } from "vitest";

import {
  showMenuAtBox,
  showMenuAtButton,
  showMenuFromGesture,
} from "./menu.ts";

// @vitest-environment happy-dom
import { Menu } from "#__mocks__/obsidian.ts";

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

  it("lines a right-hand control's menu up with the control's right edge", () => {
    const menu = new Menu();

    showMenuAtButton(menu as never, trigger(BUTTON), "end");

    expect(menu.position?.left).toBe(true);
  });

  it("marks the trigger, so the theme can show it pressed and the menu can follow it", () => {
    const el = trigger(BUTTON);
    const menu = new Menu();

    showMenuAtButton(menu as never, el);

    expect(menu.parentEl).toBe(el);
  });

  it("leaves a second press to close the menu, rather than reopening it", () => {
    const el = trigger(BUTTON);
    el.addClass("has-active-menu");
    const menu = new Menu();

    showMenuAtButton(menu as never, el);

    expect(menu.position).toBeNull();
    expect(menu.parentEl).toBeNull();
  });

  it("opens in the trigger's own window, which a pop-out host depends on", () => {
    const el = trigger(BUTTON);
    const menu = new Menu();

    showMenuAtButton(menu as never, el);

    expect(menu.positionDoc).toBe(el.ownerDocument);
  });
});

describe("showMenuAtBox", () => {
  it("opens under a box read earlier, in the window it names", () => {
    const doc = document;
    const rect = new DOMRect(BUTTON.x, BUTTON.y, BUTTON.width, BUTTON.height);
    const menu = new Menu();

    showMenuAtBox(menu as never, { rect, doc });

    expect(menu.position).toStrictEqual({
      x: BUTTON.x,
      y: BUTTON.y + BUTTON.height,
      width: BUTTON.width,
      overlap: true,
      left: false,
    });
    expect(menu.positionDoc).toBe(doc);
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
