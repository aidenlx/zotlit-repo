import { expect, it } from "vitest";

import { displayPages, queryToolbarControls } from "./toolbar.ts";
import type { QueryViewCapabilities } from "./view.tsx";

const all: QueryViewCapabilities = {
  views: true,
  group: true,
  filter: true,
  limit: true,
  properties: true,
  columnWidth: true,
  propertyPages: true,
  search: true,
};

it("offers every file control in a full Query View and only Results, Sort and Save as query file in a display-only host", () => {
  expect(
    queryToolbarControls(all, {
      openFile: false,
      saveAs: false,
      layout: "full",
    }),
  ).toEqual([
    "view",
    "results",
    "sort",
    "group",
    "filter",
    "properties",
    "search",
  ]);
  expect(
    queryToolbarControls(
      {
        views: false,
        group: false,
        filter: false,
        limit: false,
        properties: false,
        columnWidth: false,
        propertyPages: false,
        search: false,
      },
      { openFile: false, saveAs: true, layout: "full" },
    ),
  ).toEqual(["results", "sort", "save-as"]);
});

it("keeps the view switcher, Display, search and the file actions on a phone, and lists the other controls in Display", () => {
  expect(
    queryToolbarControls(all, {
      openFile: true,
      saveAs: true,
      layout: "phone",
    }),
  ).toEqual(["view", "display", "search", "open-file", "save-as"]);
  expect(displayPages(all)).toEqual([
    ["filter"],
    ["sort", "group", "properties"],
    ["results"],
  ]);
});
