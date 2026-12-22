import { describe, expect, it } from "vitest";

import { labelFromField, pageLabels } from "./page-label.ts";

import { printedPage } from "#__fixtures__/pdf-page.ts";

describe("the label of a page", () => {
  it("is the number of the series that the pages print, also on a title page that prints none", () => {
    expect(
      pageLabels([
        printedPage(["A title", "2024"]),
        printedPage(["102", "Text with 7 cases"]),
        printedPage(["Rivers 103", "Text"]),
        printedPage(["104 Rivers", "Text"]),
      ]).map(({ printed }) => printed),
    ).toEqual(["101", "102", "103", "104"]);
  });

  it("is the one that Zotero detects, then that of the file, when the pages print no series", () => {
    expect(
      pageLabels([
        printedPage(["Text"], { catalog: "i", detected: "5" }),
        printedPage(["Text"], { catalog: "ii" }),
        printedPage(["Text"]),
      ]),
    ).toEqual([
      { printed: null, fallback: "5" },
      { printed: null, fallback: "ii" },
      { printed: null, fallback: null },
    ]);
  });

  it.for([
    ["1345-59", 15, "1347"],
    ["1345–1359", 16, "1347"],
    ["e12-e14", 3, "E14"],
    ["1345-59", 40, null],
    ["12", 1, null],
  ] as const)(
    "of the field %s in a file of %i pages is %s",
    ([field, pageCount, label]) => {
      expect(labelFromField(field, { pageIndex: 2, pageCount })).toBe(label);
    },
  );
});
