import type { Sides } from "#/core/shell/free-area.ts";
import { describe, expect, it } from "vitest";

import {
  scrollToUncoverWords,
  stripPlace,
} from "#/core/selection/strip-place.ts";

const FREE: Sides = { left: 0, top: 0, right: 800, bottom: 600 };
const STRIP = { width: 200, height: 40, heightWithAllColors: 40 };
const line = (left: number, top: number, width = 300): Sides => ({
  left,
  top,
  right: left + width,
  bottom: top + 20,
});

const place = (
  lines: readonly Sides[],
  {
    pointer = "mouse",
    handleReach = 0,
    free = FREE,
    rail = null,
    ...size
  }: Partial<
    Parameters<typeof stripPlace>[0] & Parameters<typeof stripPlace>[1]
  > = {},
) =>
  stripPlace(
    { ...STRIP, ...size },
    { lines, free, rail, handleReach, pointer },
  );

const column = (left: number, top: number, count: number) =>
  Array.from({ length: count }, (_, at) => line(left, top + at * 20));

describe("the place of the strip", () => {
  it("is under the end of the words for a mouse, and over them for a finger", () => {
    const lines = [line(250, 300), line(250, 322, 100)];
    expect(place(lines)).toEqual({ left: 250, top: 350, grows: "down" });
    expect(place(lines, { pointer: "finger", handleReach: 44 })).toEqual({
      left: 300,
      top: 208,
      grows: "up",
    });
  });

  it("turns to the other side at the edge of the paper", () => {
    expect(place([line(250, 560)])).toMatchObject({ top: 512, grows: "up" });
    expect(place([line(250, 10)], { pointer: "finger" })).toMatchObject({
      top: 38,
      grows: "down",
    });
  });

  it.each([
    ["left", [line(0, 300, 20)], 8],
    ["right", [line(500, 300)], 592],
  ] as const)("stays in the paper at its %s edge", (_, lines, left) => {
    expect(place(lines)?.left).toBe(left);
  });

  it("stands in the area that the docked list and the keyboard leave free", () => {
    const free = { left: 300, top: 40, right: 800, bottom: 400 };
    expect(place([line(310, 360, 20)], { free })).toEqual({
      left: 308,
      top: 312,
      grows: "up",
    });
  });

  const isOff = (at: ReturnType<typeof place>, box: Sides, by: number) =>
    at!.left >= box.right + by ||
    at!.left + STRIP.width <= box.left - by ||
    at!.top >= box.bottom + by ||
    at!.top + STRIP.height <= box.top - by;

  it.each([
    ["right of", 40],
    ["left of", 480],
  ] as const)(
    "stands %s a column with no room over it or under it, off the handles",
    (_, left) => {
      const words = column(left, 20, 28);
      const finger = { pointer: "finger", handleReach: 44 } as const;
      expect(words.every((one) => isOff(place(words), one, 8))).toBe(true);
      const at = place(words, finger);
      expect(words.every((one) => isOff(at, one, 8))).toBe(true);
      const ends = [
        { ...words[0]!, right: left },
        { ...words.at(-1)!, left: left + 300 },
      ];
      expect(ends.every((one) => isOff(at, one, 44))).toBe(true);
    },
  );

  it("takes the free column over the rail when the words fill the others", () => {
    const free = { left: 0, top: 124, right: 1180, bottom: 759 };
    const lines = Array.from({ length: 29 }, (_, at) => [
      line(128, 152 + at * 20, 286),
      line(447, 124 + at * 20, 286),
    ]).flat();
    const words = lines.toSorted((a, b) => a.left - b.left);
    const rail = { left: 1114, top: 609, right: 1164, bottom: 747 };
    const size = { width: 358, heightWithAllColors: 94 };
    const at = place(words, {
      ...size,
      free,
      rail,
      pointer: "finger",
      handleReach: 44,
    })!;
    const box = { left: at.left, top: at.top - 54, width: 358, height: 94 };
    const hits = (one: Sides) =>
      box.left < one.right &&
      box.left + box.width > one.left &&
      box.top < one.bottom &&
      box.top + box.height > one.top;
    expect([...words, rail].filter(hits)).toEqual([]);
    expect(box.left + box.width).toBeLessThanOrEqual(1172);
  });

  it("leaves the room for all colors, so that they move no button", () => {
    const words = [line(250, 110)];
    const finger = { pointer: "finger", handleReach: 44 } as const;
    expect(place(words, finger)?.grows).toBe("up");
    const closed = place(words, { ...finger, heightWithAllColors: 84 });
    const open = place(words, {
      ...finger,
      height: 84,
      heightWithAllColors: 84,
    });
    expect([closed?.grows, open]).toEqual(["down", closed]);
    const atFoot = column(40, 20, 28);
    const foot = place(atFoot, { ...finger, heightWithAllColors: 84 })!;
    expect(
      place(atFoot, { ...finger, height: 84, heightWithAllColors: 84 })?.top,
    ).toBe(foot.top - 44);
  });

  it("stands at the edge of the paper when the words fill it, off the handles", () => {
    const full = Array.from({ length: 31 }, (_, at) =>
      line(0, at * 20 - 10, 800),
    );
    expect(place(full)).toMatchObject({ top: 552, left: 592 });
    const start = line(560, 30, 240);
    const end = line(0, 560, 240);
    const words = [start, ...full.slice(3, 28), end];
    const at = place(words, { pointer: "finger", handleReach: 44 });
    expect(at?.top).toBe(8);
    expect(isOff(at, { ...start, right: start.left }, 44)).toBe(true);
    expect(isOff(at, { ...end, left: end.right }, 44)).toBe(true);
  });

  it("stands beside the rail, or over it when there is no room beside it", () => {
    const words = [line(500, 500)];
    const rail = { left: 752, top: 400, right: 796, bottom: 596 };
    expect(place(words, { rail })).toMatchObject({ left: 544, top: 528 });
    const atLeft = { left: 4, top: 400, right: 48, bottom: 596 };
    expect(place([line(0, 500, 20)], { rail: atLeft })?.left).toBe(56);
    const narrow = { ...FREE, right: 250 };
    expect(
      place([line(0, 500, 20)], { free: narrow, rail: atLeft }),
    ).toMatchObject({ top: 352 });
  });

  it("is away while the words are out of sight", () => {
    expect(place([line(250, -60), line(250, 700)])).toBeNull();
  });
});

describe("the paper under the bar of the words", () => {
  const bar = { left: 0, top: 540, right: 800, bottom: 600 };
  const under = (lines: readonly Sides[], handleReach = 0) =>
    scrollToUncoverWords(lines, {
      free: { ...FREE, bottom: 540 },
      bar,
      handleReach,
    });

  it("moves by what hides the words and the handle under them", () => {
    expect(under([line(40, 400)])).toBe(0);
    expect(under([line(40, 570)])).toBe(58);
    expect(under([line(40, 480)], 44)).toBe(12);
  });

  it("does not go to words out of sight", () => {
    expect(under([line(40, 700)])).toBe(0);
    expect(under([line(40, 500), line(40, 700)])).toBe(0);
  });

  it("stays when the words go on below the pane, and still frees the last handle", () => {
    const below = column(40, 500, 8);
    expect(under(below, 44)).toBe(0);
    expect(under([...below, line(400, 500)], 44)).toBe(32);
  });
});
