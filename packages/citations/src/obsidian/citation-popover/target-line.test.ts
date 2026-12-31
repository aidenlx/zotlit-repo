import { describe, expect, it } from "vitest";

import { linesOf, nearestLine } from "./target-line.ts";

const wrapped = [
  { left: 858, right: 926, top: 156, bottom: 175 },
  { left: 128, right: 924, top: 180, bottom: 199 },
  { left: 128, right: 220, top: 204, bottom: 223 },
];

describe("linesOf", () => {
  it("joins the boxes that text of mixed direction makes on each line", () => {
    expect(
      linesOf([
        { left: 858, right: 926, top: 156, bottom: 175 },
        { left: 133, right: 149, top: 180, bottom: 199 },
        { left: 128, right: 133, top: 180, bottom: 199 },
        { left: 149, right: 220, top: 180, bottom: 199 },
      ]),
    ).toEqual([
      { left: 858, right: 926, top: 156, bottom: 175 },
      { left: 128, right: 220, top: 180, bottom: 199 },
    ]);
  });
});

describe("nearestLine", () => {
  it.each([
    ["on the first line", { x: 890, y: 165 }, 0],
    ["on a middle line", { x: 890, y: 190 }, 1],
    ["on the last line", { x: 130, y: 220 }, 2],
    ["above the target", { x: 200, y: 150 }, 1],
    ["beside the last line", { x: 400, y: 215 }, 2],
    ["left of the first line", { x: 850, y: 165 }, 0],
  ])("gives the line of a pointer %s", (_place, pointer, line) => {
    expect(nearestLine(wrapped, pointer)).toBe(line);
  });
});
