import { expect, it } from "vitest";

import { firstSort, sortEditorPresentation } from "./sort-control.tsx";

it("shows one empty Property row while the view sorts by nothing, then starts with the property in ascending order", () => {
  expect(sortEditorPresentation([])).toEqual({
    empty: true,
    propertyPlaceholder: "Property",
  });
  expect(firstSort("title", "ASC")).toEqual([
    { property: "title", direction: "ASC" },
  ]);
  expect(
    sortEditorPresentation([{ property: "title", direction: "ASC" }]).empty,
  ).toBe(false);
});
