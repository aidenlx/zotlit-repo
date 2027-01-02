import type { ListPlace } from "#/core/shell/dock-place.ts";
import { expect, it } from "vitest";

import {
  firstListWidth,
  fitsBeside,
  maxListWidth,
  MIN_LIST_PX,
  pinPress,
} from "#/core/shell/dock-place.ts";

const width = firstListWidth(false);

it.each<[ListPlace, number, number]>([
  ["auto", 819, 820],
  ["beside", 639, 640],
  ["over", 639, 640],
])(
  "with the choice %s the first list has no room beside the paper at %d px, and has it at %d px",
  (place, tooNarrow, enough) => {
    expect(fitsBeside(tooNarrow, { width, place })).toBe(false);
    expect(fitsBeside(enough, { width, place })).toBe(true);
  },
);

it("counts a stored width by what the pane shows of it", () => {
  const narrow = { width: 140, place: "beside" } as const;
  expect(fitsBeside(MIN_LIST_PX + 359, narrow)).toBe(false);
  expect(fitsBeside(MIN_LIST_PX + 360, narrow)).toBe(true);
  const wide = { width: 900, place: "beside" } as const;
  expect(fitsBeside(718, wide)).toBe(false);
  expect(fitsBeside(719, wide)).toBe(true);
});

it("takes at most half of the pane, and beside the paper leaves the paper its least width", () => {
  expect(maxListWidth(1000, true)).toBe(500);
  expect(maxListWidth(700, true)).toBe(340);
  expect(maxListWidth(700, false)).toBe(350);
  expect(maxListWidth(500, true)).toBe(MIN_LIST_PX);
});

it("starts wider for a finger, which still leaves an upright iPad room for a pinned list", () => {
  const touch = firstListWidth(true);
  expect(touch).toBeGreaterThan(width);
  expect(fitsBeside(744, { width: touch, place: "beside" })).toBe(true);
  expect(fitsBeside(744, { width: touch, place: "auto" })).toBe(false);
});

it("pins a list only where it has room, asks for the room elsewhere, and always lets go of a pinned one", () => {
  expect(pinPress(false, true)).toBe("pin");
  expect(pinPress(false, false)).toBe("ask-for-room");
  expect(pinPress(true, true)).toBe("unpin");
  expect(pinPress(true, false)).toBe("unpin");
});
