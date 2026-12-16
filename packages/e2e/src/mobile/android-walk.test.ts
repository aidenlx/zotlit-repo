import { describe, expect, it } from "vitest";

import { devicePoint } from "./android-walk.ts";

describe("a tap on the Android screen", () => {
  it("scales the CSS point by the device pixel ratio and adds the WebView offset", () => {
    expect(
      devicePoint(
        { x: 100.4, y: 50.6 },
        { devicePixelRatio: 2.625, offsetX: 12, offsetY: 48 },
      ),
    ).toEqual({ x: 276, y: 181 });
  });

  it("leaves a point at the origin of a full-screen WebView at the origin", () => {
    expect(
      devicePoint(
        { x: 0, y: 0 },
        { devicePixelRatio: 2, offsetX: 0, offsetY: 0 },
      ),
    ).toEqual({ x: 0, y: 0 });
  });
});
