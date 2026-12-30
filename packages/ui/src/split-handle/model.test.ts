import { expect, it } from "vitest";

import { clampSplit, unclampedSplitAfterKey } from "./model.ts";

it("keeps a value in its range as a whole number, and the minimum over a smaller maximum", () => {
  const range = { min: 140, max: 380 };
  expect(
    [90, 260.4, 900, Infinity].map((value) => clampSplit(value, range)),
  ).toEqual([140, 260, 380, 380]);
  expect(clampSplit(200, { min: 140, max: 100 })).toBe(140);
});

it("grows with the arrow that points to the end of the line, and leaves other keys alone", () => {
  const keys = ["ArrowRight", "ArrowLeft", "Home", "End", "ArrowUp", "Escape"];
  const after = (direction: "ltr" | "rtl") =>
    keys.map((key) =>
      unclampedSplitAfterKey(key, { value: 200, step: 16, direction }),
    );
  expect(after("ltr")).toEqual([216, 184, -Infinity, Infinity, null, null]);
  expect(after("rtl")).toEqual([184, 216, -Infinity, Infinity, null, null]);
});
