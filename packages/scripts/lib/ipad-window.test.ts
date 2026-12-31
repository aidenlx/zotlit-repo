import { describe, expect, it } from "vitest";

import type { Ipad, Point } from "./ipad-window.ts";
import {
  fillScreen,
  putBackWindows,
  sizeWindow,
  topLeft,
  withDirectionRecorded,
} from "./ipad-window.ts";

type Box = [left: number, top: number, width: number, height: number];

const LANDSCAPE = 90;
const PORTRAIT = 0;

/** How far iPadOS 27.3 lifts the shortest window off the top of an iPad 10. */
const LIFT = new Map([
  [LANDSCAPE, 110],
  [PORTRAIT, 300],
]);

/** iPadOS keeps one window for each direction, and a drag that fills one fills both. */
class FakeIpad implements Ipad {
  angle = LANDSCAPE;
  keyboard = false;
  frozen = false;
  windows = new Map<number, Box>([
    [LANDSCAPE, [0, 0, 1180, 820]],
    [PORTRAIT, [0, 0, 820, 1180]],
  ]);
  dragsOffHandle: Point[] = [];

  get box() {
    return this.windows.get(this.angle)!;
  }

  get size() {
    return this.box.slice(2);
  }

  async page() {
    const [across, down] = this.angle === LANDSCAPE ? [1180, 820] : [820, 1180];
    const [, , width, height] = this.box;
    const full = width === across && height === down;
    return { angle: this.angle, width, height, across, down, full };
  }

  async windowTopLeft(): Promise<Point> {
    return [this.box[0], this.box[1]];
  }

  async closeKeyboard() {
    this.keyboard = false;
  }

  async turnTo(angle: number) {
    this.angle = angle;
  }

  async drag(from: Point, to: Point) {
    const { across, down } = await this.page();
    const [left, top, width, height] = this.box;
    const off = [left + width - from[0], top + height - from[1]] as const;
    if (this.keyboard || off.some((each) => each <= 0 || each >= 30)) {
      this.dragsOffHandle.push(from);
      return;
    }
    if (this.frozen) return;
    const [right, bottom] = [to[0] + off[0], to[1] + off[1]];
    if (right === across && bottom === down) {
      this.windows.set(LANDSCAPE, [0, 0, 1180, 820]);
      this.windows.set(PORTRAIT, [0, 0, 820, 1180]);
      return;
    }
    const newTop = bottom < down * 0.8 ? LIFT.get(this.angle)! : 0;
    this.windows.set(this.angle, [
      across - right,
      newTop,
      2 * right - across,
      Math.max(486, bottom - newTop),
    ]);
  }
}

describe("a window of iPadOS", () => {
  it.each([
    { angle: LANDSCAPE, width: 700, height: 820, place: [240, 0] },
    { angle: LANDSCAPE, width: 700, height: 440, place: [240, 110] },
    { angle: LANDSCAPE, width: 380, height: 400, place: [400, 110] },
    { angle: PORTRAIT, width: 640, height: 1180, place: [90, 0] },
    { angle: PORTRAIT, width: 400, height: 500, place: [210, 300] },
  ])(
    "fills the screen again after size($width, $height) at $angle degrees",
    async ({ angle, width, height, place }) => {
      const ipad = new FakeIpad();
      ipad.angle = angle;
      await sizeWindow(ipad, width, height);
      expect(await topLeft(ipad, await ipad.page())).toEqual(place);
      await fillScreen(ipad);
      expect(await ipad.page()).toMatchObject({ full: true });
      expect(ipad.dragsOffHandle).toEqual([]);
    },
  );

  it("types nothing when the soft keyboard is over the handle", async () => {
    const ipad = new FakeIpad();
    ipad.keyboard = true;
    await sizeWindow(ipad, 700, 820);
    expect(ipad.dragsOffHandle).toEqual([]);
    expect(ipad.size).toEqual([700, 820]);
  });

  it("tells that the window does not fill the screen", async () => {
    const ipad = new FakeIpad();
    await sizeWindow(ipad, 700, 440);
    ipad.frozen = true;
    await expect(fillScreen(ipad)).rejects.toThrow("it is 700x486");
  });
});

describe("the end of a hold", () => {
  async function resizeInBothDirections(ipad: FakeIpad) {
    let before = await withDirectionRecorded(ipad, {
      angle: ipad.angle,
      windows: [],
    });
    await sizeWindow(ipad, 700, 440);
    await ipad.turnTo(PORTRAIT);
    for (const width of [640, 400]) {
      before = await withDirectionRecorded(ipad, before);
      await sizeWindow(ipad, width, 500);
    }
    return before;
  }

  it("leaves the full screen in each direction that the hold made smaller", async () => {
    const ipad = new FakeIpad();
    await putBackWindows(ipad, await resizeInBothDirections(ipad));
    expect(ipad.angle).toBe(LANDSCAPE);
    expect(ipad.size).toEqual([1180, 820]);
    await ipad.turnTo(PORTRAIT);
    expect(ipad.size).toEqual([820, 1180]);
  });

  it("leaves the smaller window that the hold found", async () => {
    const ipad = new FakeIpad();
    ipad.windows.set(LANDSCAPE, [240, 110, 700, 500]);
    await putBackWindows(ipad, await resizeInBothDirections(ipad));
    expect(ipad.box).toEqual([240, 110, 700, 500]);
  });

  it("tells when the window stays smaller than the hold found it", async () => {
    const ipad = new FakeIpad();
    const found = { ...(await ipad.page()), width: 900, height: 700 };
    const windows = [{ ...found, full: false, bottom: 300 }];
    await expect(
      putBackWindows(ipad, { angle: LANDSCAPE, windows }),
    ).rejects.toThrow("was 900x700 before the hold and is 900x486 now");
  });
});
