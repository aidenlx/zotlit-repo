import { expect, it } from "vitest";

import {
  groupEditorPresentation,
  groupPropertyOptions,
} from "./group-control.tsx";
import type { PropertyOption } from "./properties.ts";

const options: PropertyOption[] = [
  { path: "itemType", label: "Item type", kind: "text", icon: "box" },
];

it("shows the Property placeholder with no None option while ungrouped, and enables Remove only while grouped", () => {
  expect(groupEditorPresentation({})).toEqual({
    property: "",
    propertyPlaceholder: "Property",
    canRemove: false,
  });
  expect(groupPropertyOptions({}, options).map(({ path }) => path)).toEqual([
    "itemType",
  ]);
  expect(
    groupEditorPresentation({
      groupBy: { property: "itemType", direction: "ASC" },
    }),
  ).toEqual({
    property: "itemType",
    propertyPlaceholder: "Property",
    canRemove: true,
  });
});
