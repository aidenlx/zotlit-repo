import { describe, expect, it } from "vitest";

import type { Ipad, Point, WindowsBefore } from "./ipad-window.ts";
import {
  fillScreen,
  putBackWindows,
  sizeWindow,
  topLeft,
  withWindowsFound,
} from "./ipad-window.ts";

type Box = [left: number, top: number, width: number, height: number];

const LANDSCAPE = 90;
const PORTRAIT = 0;

const SCREENS = new Map<number, Box>([
  [LANDSCAPE, [0, 0, 1180, 820]],
  [PORTRAIT, [0, 0, 820, 1180]],
]);
/** How far iPadOS 27.3 lifts the shortest window off the top of an iPad 10. */
const LIFT = new Map([
  [LANDSCAPE, 110],
  [PORTRAIT, 300],
]);

/** iPadOS keeps one window for each direction, and only a drag in that direction changes it. The full screen is one state of both directions: it hides the window that the other direction keeps. */
class FakeIpad implements Ipad {
  angle = LANDSCAPE;
  keyboard = false;
  frozen = false;
  fullScreen = true;
  kept = new Map(SCREENS);
  dragsOffHandle: Point[] = [];

  get box() {
    return (this.fullScreen ? SCREENS : this.kept).get(this.angle)!;
  }

  get size() {
    return this.box.slice(2);
  }

  async page() {
    const [, , across, down] = SCREENS.get(this.angle)!;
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
    this.fullScreen = right === across && bottom === down;
    const newTop = bottom < down * 0.8 ? LIFT.get(this.angle)! : 0;
    this.kept.set(this.angle, [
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
  async function resizeThenPutBack(
    ipad: FakeIpad,
    ...steps: [angle: number, width: number, height: number][]
  ) {
    const { angle } = ipad;
    let before: WindowsBefore = { angle };
    for (const [direction, width, height] of steps) {
      await ipad.turnTo(direction);
      before = await withWindowsFound(ipad, before);
      await sizeWindow(ipad, width, height);
    }
    await putBackWindows(ipad, before);
  }

  async function sizes(ipad: FakeIpad) {
    await ipad.turnTo(PORTRAIT);
    const portrait = ipad.size;
    await ipad.turnTo(LANDSCAPE);
    return { portrait, landscape: ipad.size };
  }

  const FULL = { portrait: [820, 1180], landscape: [1180, 820] };

  it("leaves the full screen and the direction of the start", async () => {
    const ipad = new FakeIpad();
    await resizeThenPutBack(ipad, [LANDSCAPE, 700, 440], [PORTRAIT, 400, 500]);
    expect(ipad.angle).toBe(LANDSCAPE);
    expect(await sizes(ipad)).toEqual(FULL);
  });

  it("leaves no small window that a later hold brings back", async () => {
    const ipad = new FakeIpad();
    await resizeThenPutBack(ipad, [LANDSCAPE, 700, 440], [PORTRAIT, 400, 500]);
    await sizeWindow(ipad, 700, 820);
    expect(await sizes(ipad)).toEqual({ ...FULL, landscape: [700, 820] });
  });

  it("does not take a window that iPadOS hid at the start for one that a person left", async () => {
    const ipad = new FakeIpad();
    ipad.kept.set(PORTRAIT, [210, 300, 400, 486]);
    await resizeThenPutBack(ipad, [LANDSCAPE, 700, 820], [PORTRAIT, 640, 1180]);
    await sizeWindow(ipad, 700, 820);
    expect(await sizes(ipad)).toEqual({ ...FULL, landscape: [700, 820] });
  });

  it.each([
    { found: { portrait: [640, 1180], landscape: FULL.landscape } },
    { found: { portrait: FULL.portrait, landscape: [700, 500] } },
    { found: { portrait: [640, 1180], landscape: [700, 500] } },
  ])("leaves the windows $found that the hold found", async ({ found }) => {
    const ipad = new FakeIpad();
    ipad.fullScreen = false;
    if (found.portrait !== FULL.portrait)
      ipad.kept.set(PORTRAIT, [90, 0, 640, 1180]);
    if (found.landscape !== FULL.landscape)
      ipad.kept.set(LANDSCAPE, [240, 110, 700, 500]);
    ipad.angle = PORTRAIT;
    await resizeThenPutBack(ipad, [PORTRAIT, 400, 1180], [LANDSCAPE, 700, 820]);
    expect(await sizes(ipad)).toEqual(found);
  });

  it("tells when the window stays smaller than the hold found it", async () => {
    const ipad = new FakeIpad();
    const { windows } = await withWindowsFound(ipad, { angle: LANDSCAPE });
    const [here, there] = windows!;
    const found = {
      ...here,
      width: 900,
      height: 700,
      bottom: 300,
      full: false,
    };
    await expect(
      putBackWindows(ipad, { angle: LANDSCAPE, windows: [found, there] }),
    ).rejects.toThrow("was 900x700 before the hold and is 900x486 now");
  });
});
