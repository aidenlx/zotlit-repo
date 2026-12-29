import { expect, it } from "vitest";

import { preferredPaneType } from "./pane-type.ts";

const storing = (value: unknown) => ({ read: () => value });

it.each(["tab", "split", "window"] as const)(
  "names the %s pane the link should carry",
  (paneType) => {
    expect(preferredPaneType(storing(paneType))).toBe(paneType);
  },
);

it.each([
  ["the active-tab choice", "active"],
  ["an unset pref", undefined],
  ["a hand-edited value Obsidian has no pane for", "popout"],
  ["a non-string value", 3],
])("leaves the pane unnamed for %s", (_label, stored) => {
  expect(preferredPaneType(storing(stored))).toBeUndefined();
});
