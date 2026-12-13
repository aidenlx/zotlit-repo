import { describe, expect, it } from "vitest";

import { previewPlaceholderModel } from "./preview-placeholder.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";

const FILE = parseQueryFile(`views:
  - type: annotations
    name: Yellow
    from: annotations
    filters: colorName == "yellow"
  - type: annotations
    name: Mine
    from: annotations
    filters: item == this.item
`);

describe("previewPlaceholderModel", () => {
  it("names the file and summarizes every view", () => {
    expect(
      previewPlaceholderModel({ name: "Reading", file: FILE }),
    ).toMatchObject({
      name: "Reading",
      views: [
        { name: "Yellow", summary: "Annotations" },
        {
          name: "Mine",
          summary: "Annotations · Only this note's item",
        },
      ],
      problems: [],
    });
  });

  it("shows only the named view", () => {
    expect(
      previewPlaceholderModel({
        name: "Reading › Mine",
        file: FILE,
        viewName: "Mine",
      }),
    ).toMatchObject({
      name: "Reading › Mine",
      views: [
        {
          name: "Mine",
          summary: "Annotations · Only this note's item",
        },
      ],
      problems: [],
    });
  });

  it("names a view that the file does not contain", () => {
    expect(
      previewPlaceholderModel({
        name: "Reading › Methods",
        file: FILE,
        viewName: "Methods",
      }),
    ).toMatchObject({
      views: [],
      problems: ['The query has no view named "Methods".'],
    });
  });

  it("names a key that the query does not know, and the key it most likely means", () => {
    expect(
      previewPlaceholderModel({
        name: "Reading",
        file: parseQueryFile(`filter: colorName == "yellow"
views:
  - type: annotations
    name: Yellow
    from: annotations
    rowHeight: tall
`),
      }).problems,
    ).toEqual([
      'This query has an unknown key "filter". Did you mean "filters"?',
      'This query has an unknown key "rowHeight". Remove it or correct its spelling.',
    ]);
  });
});
