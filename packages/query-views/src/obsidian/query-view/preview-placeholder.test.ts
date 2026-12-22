import { describe, expect, it } from "vitest";

import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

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

  it("keeps a wrong value a problem beside the warning of an unknown key", () => {
    expect(
      previewPlaceholderModel({
        name: "Reading",
        file: parseQueryFile(`views:
  - type: table
    name: Papers
    from: items
    limit: -1
    rowHeight: tall
`),
      }),
    ).toMatchObject({
      problems: [anyOf(String)],
      warnings: [anyOf(String)],
    });
  });
});
