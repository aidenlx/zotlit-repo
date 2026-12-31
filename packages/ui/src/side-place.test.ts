import { expect, it } from "vitest";

import { sidePlace } from "./side-place.ts";

const free = { top: 30, bottom: 1147 };

it.each([
  {
    field: "high in the window",
    anchor: { top: 80, bottom: 120 },
    free,
    place: { side: "below", edge: 120, room: 1027 },
  },
  {
    field: "with just the height of the popup under it",
    anchor: { top: 831, bottom: 871 },
    free,
    place: { side: "below", edge: 871, room: 276 },
  },
  {
    field: "too low for the popup",
    anchor: { top: 1070, bottom: 1110 },
    free,
    place: { side: "above", edge: 1070, room: 1040 },
  },
  {
    field: "at the top of the little room over a keyboard",
    anchor: { top: 80, bottom: 120 },
    free: { top: 30, bottom: 250 },
    place: { side: "below", edge: 120, room: 130 },
  },
  {
    field: "under the free part of the window",
    anchor: { top: 1160, bottom: 1200 },
    free,
    place: { side: "above", edge: 1147, room: 1117 },
  },
])("places the popup of a field $field", ({ anchor, free: window, place }) => {
  expect(sidePlace({ anchor, free: window, height: 276 })).toEqual(place);
});
