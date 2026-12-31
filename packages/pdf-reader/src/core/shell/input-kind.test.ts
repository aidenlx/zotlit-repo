import { expect, it } from "vitest";

import { inputAt, pointed } from "#/core/shell/input-kind.ts";

type Pointed = Parameters<typeof pointed>[1];

const event = (over: Partial<Pointed>): Pointed => ({
  type: "pointermove",
  pointerType: "mouse",
  clientX: 0,
  clientY: 0,
  buttons: 0,
  timeStamp: 0,
  onControl: false,
  stripOpen: false,
  ...over,
});
const press = (over: Partial<Pointed> = {}) =>
  event({ type: "pointerdown", pointerType: "touch", ...over });
const kindAfter = (touchScreen: boolean, ...events: readonly Pointed[]) =>
  events.reduce(pointed, inputAt(touchScreen)).kind;

it("follows a finger or a pen that presses, and a mouse that moves", () => {
  expect(kindAfter(false, press())).toBe("finger");
  expect(kindAfter(false, press({ pointerType: "pen" }))).toBe("finger");
  expect(
    kindAfter(
      true,
      event({ timeStamp: 100 }),
      event({ clientX: 5, timeStamp: 200 }),
    ),
  ).toBe("mouse");
});

it("does not take the mouse event that a browser sends after a touch for a mouse", () => {
  const echo = event({ clientX: 50, timeStamp: 1400 });
  expect(kindAfter(false, event({}), press({ timeStamp: 1000 }), echo)).toBe(
    "finger",
  );
  expect(
    kindAfter(false, event({}), press({ timeStamp: 1000 }), {
      ...echo,
      timeStamp: 1800,
    }),
  ).toBe("mouse");
});

it("does not take a mouse that stands still or drags for a mouse that moves", () => {
  const still = event({ clientX: 1, timeStamp: 100 });
  expect(kindAfter(true, event({}), still)).toBe("finger");
  const drag = event({ clientX: 80, buttons: 1, timeStamp: 100 });
  expect(kindAfter(true, event({}), drag)).toBe("finger");
});

it.each([{ onControl: true }, { stripOpen: true }])(
  "waits while the mouse is over a control, or while the strip is open: %o",
  (held) => {
    const over = event({ clientX: 40, timeStamp: 100, ...held });
    expect(kindAfter(true, event({}), over)).toBe("finger");
    const off = event({ clientX: 90, timeStamp: 200 });
    expect(kindAfter(true, event({}), over, off)).toBe("mouse");
  },
);

it("follows a finger on the paper while the strip is open, and none on a control", () => {
  expect(kindAfter(false, press({ stripOpen: true }))).toBe("finger");
  expect(kindAfter(false, press({ onControl: true }))).toBe("mouse");
});
