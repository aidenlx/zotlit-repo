import type { PageFacts, PageStructureRecord } from "#pdf-record/index.ts";
import { describe, expect, it } from "vitest";

import { labelFromField, pageLabels, printedLabels } from "./page-label.ts";

import { printedRecord } from "#__fixtures__/pdf-page.ts";
import { drain } from "#replica/writer.ts";

const labelsOf = ({ pages, ...document }: PageStructureRecord) =>
  pageLabels(drain(printedLabels(pages)), document);

describe("the label of a page", () => {
  it("is the number of the series that the pages print, also on a title page that prints none", () => {
    expect(
      labelsOf(
        printedRecord([
          ["A title", "2024"],
          ["102", "Text with 7 cases"],
          ["Rivers 103", "Text"],
          ["104 Rivers", "Text"],
        ]),
      ).map(({ printed }) => printed),
    ).toEqual(["101", "102", "103", "104"]);
  });

  it("is the number at the edge that a reader sees on a page turned by 90 degrees", () => {
    const { pages, ...facts } = printedRecord([["11"], ["12"], ["13"]]);
    const turned = pages.map((page): PageFacts => {
      if (page.status === "failed") return page;
      const [number] = page.lines;
      const body = Array.from({ length: 6 }, (_, at) => ({
        ...number!,
        text: `Row ${"abcdef"[at]}`,
        box: [100 + 60 * at, 72, 110 + 60 * at, 700] as const,
        rotation: 90,
      }));
      return {
        ...page,
        rotate: 90,
        lines: [
          { ...number!, box: [560, 380, 570, 392], rotation: 90 },
          ...body,
        ],
      };
    });
    expect(
      labelsOf({ ...facts, pages: turned }).map(({ printed }) => printed),
    ).toEqual(["11", "12", "13"]);
  });

  it("is the first number of a page number with the page count", () => {
    expect(
      labelsOf(
        printedRecord([
          ["Rivers 2024, 16, 462 1 of 3", "Text 5"],
          ["Rivers 2024, 16, 462 2 of 3", "Text 6"],
          ["Rivers 2024, 16, 462 3 of 3", "Text"],
        ]),
      ).map(({ printed }) => printed),
    ).toEqual(["1", "2", "3"]);
  });

  it("is the marked number of a file page that holds two paper pages", () => {
    const spreads = Array.from({ length: 14 }, (_, at) => [
      `p${2 * at + 10} Report`,
      `Report p${2 * at + 11}`,
    ]);
    expect(
      labelsOf(
        printedRecord([["Report", "Text"], ...spreads, ["Report", "p39"]]),
      ).map(({ printed }) => printed),
    ).toEqual([null, ...spreads.map((_, at) => String(2 * at + 10)), "39"]);
  });

  it("is the marked number of the page where it differs from the series", () => {
    expect(
      labelsOf(
        printedRecord([
          ["p10 Report", "Text"],
          ["p11 Report", "Text"],
          ["p13 Report", "Text"],
          ["Report", "Text"],
          ["p14 Report", "Text"],
        ]),
      ).map(({ printed }) => printed),
    ).toEqual(["10", "11", "13", "13", "14"]);
  });

  it("is the printed number before a blank page that the file leaves out, also when a contents entry fits the numbers after it", () => {
    const first = Array.from({ length: 9 }, (_, at) => String(at + 1));
    const second = Array.from({ length: 10 }, (_, at) => String(at + 11));
    expect(
      labelsOf(
        printedRecord([
          ["Rivers"],
          ["Foreword"],
          ["Contents", "1 Introduction"],
          ...[...first, ...second].map((number) => [`Rivers ${number}`]),
        ]),
      ).map(({ printed }) => printed),
    ).toEqual([null, null, null, ...first, ...second]);
  });

  it.for([
    ["that the header of each page repeats", ["p53", "p53", "p53", "p53"]],
    ["that ends a line of few pages", ["p53", "", "", "", "", "p63"]],
  ] as const)("is no protein name %s", ([, names]) => {
    expect(
      labelsOf(printedRecord(names.map((name) => ["Text", name]))).map(
        ({ printed }) => printed,
      ),
    ).toEqual(names.map(() => null));
  });

  it("is no number of a date or a ratio, which does not go up with the pages", () => {
    expect(
      labelsOf(
        printedRecord([
          ["Downloaded 10/28", "Text"],
          ["Downloaded 10/28", "Text"],
          ["Downloaded 10/28", "Text"],
        ]),
      ).map(({ printed }) => printed),
    ).toEqual([null, null, null]);
  });

  it.for([
    ["the ones that Zotero detects", ["5", "6"], ["i", "ii"], ["5", "6"]],
    [
      "those of the file, when Zotero detects none",
      null,
      ["i", "ii"],
      ["i", "ii"],
    ],
    ["none, when the file gives none either", null, null, [null, null]],
    ["none before the page 1 of Zotero", ["-", "1"], ["i", "1"], [null, "1"]],
    ["none for an empty label of the file", null, ["", "ii"], [null, "ii"]],
  ] as const)(
    "is, when the pages print no series, %s",
    ([, detectedLabels, fileLabels, fallbacks]) => {
      expect(
        labelsOf(
          printedRecord([["Text"], ["Text"]], {
            pageLabels: fileLabels,
            detectedLabels,
          }),
        ),
      ).toEqual(fallbacks.map((fallback) => ({ printed: null, fallback })));
    },
  );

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
