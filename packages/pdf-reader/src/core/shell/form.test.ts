import { expect, it } from "vitest";

import { sizeOf, turnOf } from "#/core/shell/form.ts";

const PORTRAIT = { width: 390, height: 700, keyboard: 0 };

it("gives a small layout to a pane under 500 px, and a wide one from there on", () => {
  const paneOf = (width: number, fitsList = false) =>
    sizeOf({ width, phone: null, fitsList });
  expect([paneOf(499), paneOf(500), paneOf(1200, true)]).toEqual([
    "narrow",
    "tight",
    "roomy",
  ]);
  expect(paneOf(0)).toBeNull();
});

it("gives a phone the layout of its turn, at each width", () => {
  const phoneOf = (area: typeof PORTRAIT) =>
    sizeOf({
      width: area.width,
      phone: turnOf(area, null),
      fitsList: true,
    });
  expect(phoneOf(PORTRAIT)).toBe("phone");
  expect(phoneOf({ width: 844, height: 340, keyboard: 0 })).toBe("side");
  expect(phoneOf({ width: 0, height: 0, keyboard: 0 })).toBeNull();
});

it("does not take the open keyboard for a turn, and takes a new width for one", () => {
  const upright = turnOf(PORTRAIT, null);
  const typing = { width: 390, height: 300, keyboard: 336 };
  expect(turnOf(typing, upright).onSide).toBe(false);
  expect(turnOf({ ...typing, height: 40 }, upright).onSide).toBe(false);
  expect(turnOf(typing, null).onSide).toBe(false);
  const turned = turnOf({ width: 844, height: 100, keyboard: 200 }, upright);
  expect(turned.onSide).toBe(true);
  expect(turnOf(PORTRAIT, turned).onSide).toBe(false);
});
