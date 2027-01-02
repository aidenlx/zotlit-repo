import type { PopoverRect } from "#/core/host.ts";
import type { Edge } from "#/core/shell/edge.ts";
import { expect, it } from "vitest";

import { besideBar, overBar, withinPane } from "./panel-place.ts";

it("keeps the panel in its pane when a button stands at the right of Display", () => {
  const pane = { left: 400, top: 0, right: 673, bottom: 600 };
  const anchor = { left: 605, top: 568, right: 637, bottom: 600 };
  const place = withinPane(overBar, () => pane);
  expect(place({ anchor, width: 257, height: 220 })).toEqual({
    left: 408,
    top: 340,
  });
});

it("puts the panel of a tool between the bar and the paper, level with the tool", () => {
  const pane = { left: 0, top: 0, right: 800, bottom: 600 };
  const size = { width: 300, height: 200 };
  const lying = { left: 200, top: 550, right: 600, bottom: 590 };
  const pen = { left: 380, top: 552, right: 412, bottom: 588 };
  const place = (side: Edge, bar: PopoverRect, anchor: PopoverRect) =>
    besideBar(side, { bar: () => bar, pane: () => pane })({ anchor, ...size });
  expect(place("top", lying, pen)).toEqual({ left: 246, top: 342 });
  expect(place("bottom", lying, pen)).toEqual({ left: 246, top: 598 });

  const standing = { left: 10, top: 100, right: 50, bottom: 500 };
  const first = { left: 12, top: 104, right: 48, bottom: 136 };
  const middle = { ...first, top: 284, bottom: 316 };
  expect(place("right", standing, middle)).toEqual({ left: 58, top: 200 });
  expect(place("right", standing, first)).toEqual({ left: 58, top: 20 });
  expect(place("left", standing, middle)).toEqual({ left: -298, top: 200 });
});
