import { describe, expect, it } from "vitest";

import {
  centerOf,
  pinchFingers,
  pinchSpan,
  touchableArea,
} from "./gestures.ts";

describe("touchableArea", () => {
  it("keeps both fingers of a pinch on the page of an iPhone, above the lower bar of the reader", () => {
    const page = touchableArea({
      box: [0, 72, 375, 667],
      paddingBottom: 169,
      windowHeight: 667,
    });
    const { near, far } = pinchSpan(page);
    const fingers = pinchFingers(centerOf(page), [far, near]);
    const bar = { top: 497 };
    for (const [, , y] of fingers.flat()) {
      expect(y).toBeGreaterThan(72);
      expect(y).toBeLessThan(bar.top);
    }
  });
});
