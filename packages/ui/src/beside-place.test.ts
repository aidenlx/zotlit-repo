import { expect, it } from "vitest";

import { besidePlace } from "./beside-place.ts";

it("stands beside a box, level with its anchor, on the side with more room", () => {
  expect(
    besidePlace({
      box: new DOMRect(672, 50, 320, 400),
      rowTop: 120,
      bounds: { left: 0, right: 1000 },
      gap: 8,
      width: 288,
      height: 200,
    }),
  ).toEqual({ left: 376, top: 120 });
});

it("stays inside the box's height, and stands right of a box at the left edge", () => {
  expect(
    besidePlace({
      box: new DOMRect(0, 50, 320, 400),
      rowTop: 420,
      bounds: { left: 0, right: 1000 },
      gap: 8,
      width: 288,
      height: 200,
    }),
  ).toEqual({ left: 328, top: 250 });
});
