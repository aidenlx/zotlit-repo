import { describe, expect, it } from "vitest";

import type { Box, Point } from "./safe-polygon.ts";
import { SafePolygon } from "./safe-polygon.ts";

const popover: Box = { left: 250, top: 209, right: 700, bottom: 420 };

function track(points: readonly Point[], box = popover): boolean[] {
  const [start, ...moves] = points;
  const polygon = new SafePolygon(start!);
  return moves.map((to) => polygon.move(to, box));
}

function line(from: Point, to: Point, step: number): Point[] {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const count = Math.ceil(length / step);
  return Array.from({ length: count + 1 }, (_, i) => ({
    x: Math.round(from.x + ((to.x - from.x) * i) / count),
    y: Math.round(from.y + ((to.y - from.y) * i) / count),
  }));
}

describe("SafePolygon", () => {
  it.each([
    ["below, across the next line", { x: 750, y: 165 }, { x: 640, y: 230 }],
    ["below and far to the left", { x: 1100, y: 195 }, { x: 260, y: 215 }],
    ["above", { x: 300, y: 500 }, { x: 690, y: 410 }],
    ["to the right", { x: 40, y: 300 }, { x: 260, y: 212 }],
    ["to its nearest corner", { x: 760, y: 190 }, { x: 700, y: 209 }],
  ])(
    "holds on each whole-pixel point of a straight path to a popover %s",
    (_place, from, to) => {
      for (const step of [1, 3, 8, 40])
        expect(
          track(line(from, to, step)),
          `steps of ${step} px`,
        ).not.toContain(false);
    },
  );

  it("releases on the first move that turns away", () => {
    expect(
      track([
        { x: 750, y: 165 },
        { x: 730, y: 180 },
        { x: 735, y: 172 },
      ]),
    ).toEqual([true, false]);
  });

  it("releases a pointer that passes beside the popover", () => {
    expect(
      track([
        { x: 750, y: 165 },
        { x: 750, y: 190 },
      ]),
    ).toEqual([false]);
  });

  it("releases a slow pointer that turns away one pixel at a time", () => {
    expect(
      track([0, 1, 2, 3, 4].map((i) => ({ x: 750 + i, y: 165 - i }))),
    ).toEqual([true, false, false, false]);
  });

  it("holds again when the pointer turns back to the popover", () => {
    expect(
      track([
        { x: 750, y: 180 },
        { x: 750, y: 160 },
        { x: 735, y: 170 },
      ]),
    ).toEqual([false, true]);
  });

  it("keeps its answer when the browser reports the same point again", () => {
    expect(
      track([
        { x: 750, y: 180 },
        { x: 740, y: 190 },
        { x: 740, y: 190 },
        { x: 750, y: 160 },
        { x: 750, y: 160 },
      ]),
    ).toEqual([true, true, false, false]);
  });

  it("starts a new path from the point where the pointer rests", () => {
    const polygon = new SafePolygon({ x: 750, y: 180 });
    expect(polygon.move({ x: 750, y: 160 }, popover)).toBe(false);

    polygon.rest({ x: 750, y: 160 });

    expect(polygon.move({ x: 749, y: 160 }, popover)).toBe(true);
  });
});
