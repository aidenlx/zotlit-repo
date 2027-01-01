import { expect, it } from "vitest";

import { overBar, withinPane } from "./panel-place.ts";

it("keeps the panel in its pane when a button stands at the right of Display", () => {
  const pane = { left: 400, top: 0, right: 673, bottom: 600 };
  const anchor = { left: 605, top: 568, right: 637, bottom: 600 };
  const place = withinPane(overBar, () => pane);
  expect(place({ anchor, width: 257, height: 220 })).toEqual({
    left: 408,
    top: 340,
  });
});
