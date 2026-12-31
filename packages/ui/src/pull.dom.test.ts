import { afterEach, beforeEach, expect, it } from "vitest";

import type { Pull } from "./pull.ts";
import { watchPull } from "./pull.ts";

let bar: HTMLElement;
let grip: HTMLElement;
let told: string[];
let pull: Pull;
let lifetime: AbortController;

const fire = (
  target: EventTarget,
  type: string,
  init: PointerEventInit = {},
) => {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      ...init,
    }),
  );
};
const click = () =>
  grip.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

beforeEach(() => {
  told = [];
  lifetime = new AbortController();
  bar = document.body.appendChild(document.createElement("div"));
  grip = bar.appendChild(document.createElement("button"));
  grip.addEventListener("click", () => told.push("click"));
  pull = watchPull(bar, {
    signal: lifetime.signal,
    startsOn: (pressed) => pressed === grip,
    onPull: ({ fromPressX, fromPressY }) =>
      told.push(`${fromPressX},${fromPressY}`),
    onEnd: (outcome) => told.push(outcome),
  });
});
afterEach(() => {
  lifetime.abort();
  bar.remove();
});

it.each([
  ["mouse", 4],
  ["touch", 8],
])("begins when a %s moved %i px, and keeps the click", (pointerType, slop) => {
  fire(grip, "pointerdown", { pointerType, clientX: 100 });
  fire(document, "pointermove", { pointerType, clientX: 100 + slop - 1 });
  expect(told).toEqual([]);
  fire(document, "pointermove", { pointerType, clientX: 100 + slop });
  fire(document, "pointermove", { pointerType, clientX: 101, clientY: 30 });
  fire(document, "pointerup", { pointerType });
  click();
  fire(document, "pointermove", { pointerType, clientX: 300 });
  expect(told).toEqual([`${slop},0`, "1,30", "dropped"]);
});

it("leaves a press that does not move to the button under it", () => {
  fire(grip, "pointerdown");
  fire(document, "pointerup");
  click();
  expect(told).toEqual(["click"]);
});

it("begins only where it may, with the first button, and follows its own pointer", () => {
  fire(bar, "pointerdown");
  fire(document, "pointermove", { clientX: 50 });
  fire(grip, "pointerdown", { button: 2 });
  fire(document, "pointermove", { clientX: 50 });
  fire(grip, "pointerdown");
  fire(document, "pointermove", { pointerId: 2, clientX: 50 });
  expect(told).toEqual([]);
});

it.each([
  ["the browser takes the touch", () => fire(document, "pointercancel")],
  ["its owner cancels it", () => pull.cancel()],
  ["it is no longer watched", () => lifetime.abort()],
  ["a touch ended with no event", () => fire(grip, "pointerdown")],
])("is cancelled when %s", (_, stop) => {
  fire(grip, "pointerdown");
  fire(document, "pointermove", { clientX: 50 });
  stop();
  fire(document, "pointerup");
  expect(told).toEqual(["50,0", "cancelled"]);
});
