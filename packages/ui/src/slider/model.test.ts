import { expect, it } from "vitest";

import { nearestIn, progressOf, valueAfterKey, valueAt } from "./model.ts";

const WIDTH = { min: 0.5, max: 12, step: 0.5 };
const TEXT = { min: 8, max: 48, step: 1 };

it("gives the small values the first half of the track, and both ends their value", () => {
  const places = [0, 0.25, 0.5, 0.75, 1];
  expect(places.map((progress) => valueAt(progress, WIDTH))).toEqual([
    0.5, 1, 3.5, 7, 12,
  ]);
  expect(places.map((progress) => valueAt(progress, TEXT))).toEqual([
    8, 11, 18, 31, 48,
  ]);
});

it.each([WIDTH, TEXT])(
  "finds the place of each value of $min to $max again",
  (range) => {
    const count = (range.max - range.min) / range.step + 1;
    const values = Array.from(
      { length: count },
      (_, index) => range.min + index * range.step,
    );
    expect(
      values.map((value) => valueAt(progressOf(value, range), range)),
    ).toEqual(values);
  },
);

it("takes the nearest step, and the nearest end outside the range", () => {
  expect([0.4, 3.3, 99, -1].map((value) => nearestIn(value, WIDTH))).toEqual([
    0.5, 3.5, 12, 0.5,
  ]);
});

it("steps with the keys of a slider, turns the side arrows with the text, and leaves other keys alone", () => {
  const keys = [
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "PageUp",
    "PageDown",
    "Home",
    "End",
    "Enter",
  ];
  const after = (direction: "ltr" | "rtl") =>
    keys.map((key) =>
      valueAfterKey(key, { value: 6, range: WIDTH, direction }),
    );
  const rest = [6.5, 5.5, 8.5, 3.5, 0.5, 12, null];
  expect(after("ltr")).toEqual([5.5, 6.5, ...rest]);
  expect(after("rtl")).toEqual([6.5, 5.5, ...rest]);
});

it("stays at an end", () => {
  const at = { value: 47, range: TEXT, direction: "ltr" } as const;
  expect(valueAfterKey("PageUp", at)).toBe(48);
});
