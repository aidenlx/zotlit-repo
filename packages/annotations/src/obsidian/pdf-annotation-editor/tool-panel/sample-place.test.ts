import { expect, it } from "vitest";

import { samplePlace } from "./sample-place.ts";

const pane = { left: 0, top: 0, right: 800, bottom: 600 };
const size = { width: 120, height: 80 };

it.each([
  {
    side: "over",
    panel: { left: 300, top: 400, right: 620, bottom: 560 },
    place: { left: 400, top: 312 },
  },
  {
    side: "under",
    panel: { left: 300, top: 60, right: 620, bottom: 220 },
    place: { left: 400, top: 228 },
  },
  {
    side: "over, inside the pane,",
    panel: { left: -40, top: 400, right: 60, bottom: 560 },
    place: { left: 8, top: 312 },
  },
])("stands $side the panel", ({ panel, place }) => {
  expect(samplePlace({ panel, pane, ...size })).toEqual(place);
});

it("stands at a side of the panel in a low pane", () => {
  const low = { ...pane, bottom: 200 };
  const atLeft = { left: 10, top: 20, right: 330, bottom: 190 };
  const atRight = { left: 470, top: 20, right: 790, bottom: 190 };
  expect(samplePlace({ panel: atLeft, pane: low, ...size })).toEqual({
    left: 338,
    top: 20,
  });
  expect(samplePlace({ panel: atRight, pane: low, ...size })).toEqual({
    left: 342,
    top: 20,
  });
});
