import type { OutlineNode } from "#/core/chrome/model.ts";
import type { FindWords } from "#/core/host.ts";
import type { SectionPlace } from "#/core/shell/contents.ts";
import { describe, expect, it } from "vitest";

import {
  contentsRows,
  foldable,
  foldedAtFirst,
  rowOf,
  unfoldedTo,
} from "#/core/shell/contents-rows.ts";
import { placeOf, sectionAt, sectionsOf } from "#/core/shell/contents.ts";

const node = (title: string, ...items: OutlineNode[]): OutlineNode => ({
  title,
  bold: false,
  italic: false,
  dest: title,
  url: null,
  action: null,
  items,
});

const paper = sectionsOf([
  node("Introduction"),
  node("Methods", node("Data", node("Sources")), node("Analysis")),
  node("Results"),
]);
const titles = (indexes: Iterable<number>) =>
  [...indexes].map((index) => paper[index]!.node.title);
const find: FindWords = (text, words) => {
  const start = text.toLowerCase().indexOf(words);
  return start < 0 ? [] : [[start, start + words.length]];
};
const rowsOf = (folded: readonly number[], words = "") =>
  contentsRows(paper, { folded: new Set(folded), words, find });
const shown = (...args: Parameters<typeof rowsOf>) =>
  titles(rowsOf(...args).map(({ index }) => index));

const [INTRODUCTION, METHODS, DATA, SOURCES, ANALYSIS, RESULTS] = [
  0, 1, 2, 3, 4, 5,
] as const;

describe("rows", () => {
  it("stand in the order of the outline, each with its level", () => {
    expect(paper.map(({ level }) => level)).toEqual([0, 0, 1, 2, 1, 0]);
    expect(shown([])).toEqual(titles(paper.keys()));
  });

  it("hide what is under a folded entry, and keep a fold inside it", () => {
    expect(shown([METHODS, DATA])).toEqual([
      "Introduction",
      "Methods",
      "Results",
    ]);
    expect(shown([DATA])).toEqual([
      "Introduction",
      "Methods",
      "Data",
      "Analysis",
      "Results",
    ]);
    expect(shown([METHODS])).toEqual(["Introduction", "Methods", "Results"]);
    expect(rowsOf([DATA]).map(({ fold }) => fold)).toEqual([
      "none",
      "open",
      "folded",
      "none",
      "none",
    ]);
  });

  it("of a search are the hits and what they stand under, also in a fold", () => {
    const rows = rowsOf([METHODS, DATA], "sour");
    expect(rows).toEqual([
      { index: METHODS, fold: "open", hits: [] },
      { index: DATA, fold: "open", hits: [] },
      { index: SOURCES, fold: "none", hits: [[0, 4]] },
    ]);
    expect(shown([], "nothing like it")).toEqual([]);
  });

  it("start folded only in a long outline", () => {
    expect(foldedAtFirst(paper)).toEqual(new Set());
    const long = sectionsOf(
      Array.from({ length: 23 }, (_, index) =>
        node(`Chapter ${index}`, node("Summary")),
      ),
    );
    expect(foldedAtFirst(long)).toEqual(new Set(foldable(long)));
  });
});

it("marks the folded row that an entry is under, and unfolds to the entry", () => {
  const folded = new Set([METHODS, DATA]);
  const rows = rowsOf([...folded]);
  expect(rowOf(paper, rows, SOURCES)).toBe(METHODS);
  expect(rowOf(paper, rows, RESULTS)).toBe(RESULTS);
  expect(rowOf(paper, rowsOf([], "results"), SOURCES)).toBeNull();
  expect(unfoldedTo(paper, folded, SOURCES)).toEqual(new Set());
  expect(unfoldedTo(paper, folded, DATA)).toEqual(new Set([DATA]));
});

it.each([
  ["XYZ", [90, 640, null], 640],
  ["FitH", [640], 640],
  ["FitR", [90, 120, 300, 640], 640],
  ["XYZ", [90, null, null], null],
  ["Fit", [], null],
])("reads the height of a %s destination", (name, numbers, top) => {
  expect(placeOf(3, [{}, { name }, ...numbers])).toEqual({ pageIndex: 3, top });
});

describe("the entry that is read", () => {
  const at = (pageIndex: number, top: number | null): SectionPlace => ({
    pageIndex,
    top,
  });
  const places = [
    at(0, 700),
    at(1, 720),
    at(1, 400),
    null,
    at(2, null),
    at(3, 300),
  ];
  const read = (
    pageIndex: number,
    top: number,
    asked: number | null = null,
  ) => {
    const index = sectionAt(
      places,
      { pageIndex, top, height: 600, nextPageHeight: 792 },
      asked,
    );
    return index === null ? null : paper[index]!.node.title;
  };

  it("is the last one at the upper edge of the pane or before it", () => {
    expect(read(0, 792)).toBeNull();
    expect(read(0, 760)).toBe("Introduction");
    expect(read(1, 792)).toBe("Methods");
    expect(read(1, 495)).toBe("Methods");
    expect(read(1, 480)).toBe("Data");
    expect(read(2, 100)).toBe("Analysis");
  });

  it("is one near the upper edge also when the last lines of the page before stand above it", () => {
    expect(read(0, 30)).toBe("Introduction");
    expect(read(0, 10)).toBe("Methods");
    expect(read(1, 91)).toBe("Data");
    expect(read(1, 90)).toBe("Analysis");
    expect(read(2, 10)).toBe("Analysis");
  });

  it("is the one that the person went to, for as long as it is in sight", () => {
    expect(read(1, 480, METHODS)).toBe("Data");
    expect(read(1, 720, METHODS)).toBe("Methods");
    expect(read(2, 500, RESULTS)).toBe("Results");
    expect(read(2, 700, RESULTS)).toBe("Analysis");
    expect(read(0, 760, SOURCES)).toBe("Introduction");
    expect(read(0, 760, INTRODUCTION)).toBe("Introduction");
    expect(read(2, 100, ANALYSIS)).toBe("Analysis");
  });
});
