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
});
