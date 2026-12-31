import { expect, it } from "vitest";

import { popoverPlace } from "./popover-place.ts";

const ipadOnItsSideWithKeyboard = { top: 32, bottom: 390 };

it.each([
  {
    trigger: "low in the window, over the room above it",
    anchor: { top: 369, bottom: 426 },
    height: 440,
    place: { side: "above", edge: 369, room: 337, scrollsWhole: true },
  },
  {
    trigger: "of the toolbar, with the list under it",
    anchor: { top: 120, bottom: 173 },
    height: 612,
    place: { side: "below", edge: 173, room: 217, scrollsWhole: true },
  },
  {
    trigger: "in the middle, with too few rows on each side",
    anchor: { top: 190, bottom: 250 },
    height: 440,
    place: { side: "above", edge: 390, room: 358, scrollsWhole: true },
  },
  {
    trigger: "in the middle, with a popover that fits under it",
    anchor: { top: 190, bottom: 250 },
    height: 131,
    place: { side: "below", edge: 250, room: 140, scrollsWhole: false },
  },
])("places the popover of a trigger $trigger", ({ anchor, height, place }) => {
  expect(
    popoverPlace({ anchor, free: ipadOnItsSideWithKeyboard, height }),
  ).toEqual(place);
});
