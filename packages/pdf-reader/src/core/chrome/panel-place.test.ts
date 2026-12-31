import { expect, it } from "vitest";

import { overBar, withinPane } from "./panel-place.ts";

it("keeps the panel in its pane when a button stands at the right of Display", () => {
  const pane = { left: 500, top: 0, right: 800, bottom: 600 };
  const anchor = { left: 712, top: 556, right: 756, bottom: 600 };
  const place = withinPane(overBar, () => pane);
  expect(place({ anchor, width: 286, height: 220 })).toEqual({
    left: 508,
    top: 328,
  });
});
