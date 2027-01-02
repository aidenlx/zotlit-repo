import { expect, it } from "vitest";

import { swatchAt } from "./model.ts";

it("finds a swatch in two rows, and none between or beside them", () => {
  const box = (left: number, top: number) => ({
    left,
    top,
    right: left + 40,
    bottom: top + 40,
  });
  const boxes = [box(0, 0), box(40, 0), box(0, 50), box(40, 50)];
  const at = (clientX: number, clientY: number) =>
    swatchAt(boxes, { clientX, clientY });
  expect([at(40, 0), at(10, 60), at(10, 45), at(80, 10)]).toEqual([
    1,
    2,
    null,
    null,
  ]);
});
