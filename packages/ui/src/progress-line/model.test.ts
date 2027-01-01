import { expect, it } from "vitest";

import { gripOf, progressAt, stepAfterKey } from "./model.ts";

it("keeps the place of the pointer on the thumb, so a press on it moves nothing", () => {
  const thumb = { start: 100, length: 50 };
  const grip = gripOf({ pointer: 130, track: 450, thumb });
  expect([130, 230, 900].map((pointer) => progressAt(pointer, grip))).toEqual([
    0.25, 0.5, 1,
  ]);
});

it("goes to the place of a press beside the thumb, with the thumb around it", () => {
  const thumb = { start: 100, length: 50 };
  const grip = gripOf({ pointer: 225, track: 450, thumb });
  expect([225, 0].map((pointer) => progressAt(pointer, grip))).toEqual([
    0.5, 0,
  ]);
});

it("stays at the start when the thumb fills the line", () => {
  const grip = gripOf({
    pointer: 10,
    track: 40,
    thumb: { start: 0, length: 40 },
  });
  expect(progressAt(30, grip)).toBe(0);
});

it("steps with the keys of a slider and of a page, turns the side arrows with the text, and leaves other keys alone", () => {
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
  const rest = ["previous", "next", "previous", "next", "first", "last", null];
  expect(keys.map((key) => stepAfterKey(key, "ltr"))).toEqual([
    "previous",
    "next",
    ...rest,
  ]);
  expect(keys.map((key) => stepAfterKey(key, "rtl"))).toEqual([
    "next",
    "previous",
    ...rest,
  ]);
});
