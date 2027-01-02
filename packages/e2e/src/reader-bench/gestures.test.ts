import { describe, expect, it, vi } from "vitest";

import type { Point } from "./gestures.ts";
import {
  centerOf,
  flickFingers,
  pinchFingers,
  pinchSpan,
  strokePlan,
  touchableArea,
  touchPage,
} from "./gestures.ts";

it("replays the base flick in both directions when the new paper grows", () => {
  const cell = { scenario: "scroll", paper: "text", marks: 0 } as const;
  const plans = {};
  strokePlan([0, 100, 380, 500], { cell, side: "base", plans });
  const head = strokePlan([0, 50, 400, 650], { cell, side: "new", plans });
  const down = flickFingers(head, { strokes: 1, way: 1 })[0]!;
  const up = flickFingers(head, { strokes: 1, way: -1 })[0]!;
  expect([down[0], down.at(-1), up[0], up.at(-1)]).toEqual([
    [0, 190, 480],
    [91, 190, 120],
    [0, 190, 120],
    [91, 190, 480],
  ]);
  expect(head.stopPx).toBe(5200);
});

describe("touchableArea", () => {
  it.each([
    [
      "the lower bar of the reader on an iPhone",
      { box: [0, 72, 375, 667], paddingBottom: 169, windowHeight: 667 },
      497,
    ],
    [
      "the gesture zone of a turned iPhone where the reader covers nothing",
      { box: [0, 52, 667, 375], paddingBottom: 0, windowHeight: 375 },
      327,
    ],
  ] as const)("keeps both fingers of a pinch above %s", (_, pane, end) => {
    const page = touchableArea(pane);
    const { near, far } = pinchSpan(page);
    for (const [, , y] of pinchFingers(centerOf(page), [far, near]).flat()) {
      expect(y).toBeGreaterThan(pane.box[1]);
      expect(y).toBeLessThan(end);
    }
  });
});

describe("touchPage", () => {
  const bar = '<div data-zpr-part="bar">';
  const pinch = pinchFingers([188, 324], [465, 141]);
  const phone = (top: number) => ({
    coversAt: async (points: readonly Point[]) =>
      points.map(([, y]) => (y < top ? null : bar)),
    send: vi.fn(async () => {}),
  });

  it("sends no finger of a pinch with one finger on the lower bar", async () => {
    const over = phone(556);
    await expect(touchPage(pinch, over)).rejects.toThrow(
      `a finger at 188, 557 is not on the page but on ${bar}: nothing was sent to the screen`,
    );
    expect(over.send).not.toHaveBeenCalled();
  });

  it("sends a pinch that is on the page", async () => {
    const clear = phone(600);
    await touchPage(pinch, clear);
    expect(clear.send).toHaveBeenCalledOnce();
  });
});
