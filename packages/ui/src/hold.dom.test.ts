import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { watchTouchHold } from "./hold.ts";

let element: HTMLElement;
let told: string[];
let lifetime: AbortController;

const fire = (type: string, init: PointerEventInit = {}) =>
  element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      ...init,
    }),
  );
const click = (detail: number) =>
  element.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, detail }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  told = [];
  lifetime = new AbortController();
  element = document.body.appendChild(document.createElement("button"));
  element.addEventListener("click", () => told.push("click"));
  watchTouchHold(element, {
    signal: lifetime.signal,
    afterMs: 400,
    slopPx: 10,
    onHold: ({ clientX }) => {
      told.push(`hold ${clientX}`);
      return () => told.push("release");
    },
  });
});
afterEach(() => {
  lifetime.abort();
  element.remove();
  vi.useRealTimers();
});

it("tells a finger that rests, and keeps the click at its end from what is under it", () => {
  fire("pointerdown", { clientX: 5 });
  vi.advanceTimersByTime(399);
  expect(told).toEqual([]);
  vi.advanceTimersByTime(1);
  fire("pointerup", { clientX: 5 });
  click(1);
  expect(told).toEqual(["hold 5", "release"]);
  click(0);
  expect(told).toEqual(["hold 5", "release", "click"]);
});

it("leaves a short press, a finger that moves, a second finger and a mouse alone", () => {
  fire("pointerdown");
  vi.advanceTimersByTime(300);
  fire("pointerup");
  click(1);
  fire("pointerdown");
  fire("pointermove", { clientX: 11 });
  vi.advanceTimersByTime(1000);
  fire("pointerup", { clientX: 11 });
  fire("pointerdown");
  fire("pointerdown", { pointerId: 2, isPrimary: false });
  vi.advanceTimersByTime(1000);
  fire("pointerdown", { pointerType: "mouse" });
  vi.advanceTimersByTime(1000);
  expect(told).toEqual(["click"]);
});

it("lets go when the browser takes the touch, and when it is no longer watched", () => {
  fire("pointerdown");
  fire("pointermove", { clientX: 9 });
  vi.advanceTimersByTime(400);
  fire("pointercancel");
  expect(told).toEqual(["hold 0", "release"]);
  fire("pointerdown");
  lifetime.abort();
  vi.advanceTimersByTime(1000);
  expect(told).toEqual(["hold 0", "release"]);
});
