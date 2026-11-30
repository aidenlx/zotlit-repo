import { expect, it } from "vitest";

import { queryToolbarControls } from "./toolbar.ts";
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
  expect(queryToolbarControls(all, { openFile: false, saveAs: false })).toEqual(
    ["view", "results", "sort", "group", "filter", "properties", "search"],
  );
  expect(
    queryToolbarControls(
      Object.fromEntries(
        Object.keys(all).map((key) => [key, false]),
      ) as unknown as QueryViewCapabilities,
      { openFile: false, saveAs: true },
    ),
  ).toEqual(["results", "sort", "save-as"]);
});
