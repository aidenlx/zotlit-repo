import type { PageText } from "#/core/find/page-text.ts";
import type { Chapter } from "#/core/shell/progress.ts";
import { expect, it } from "vitest";

import { groupsOf, startOf } from "#/core/find/chapters.ts";
import { hitsOfWord, pageOf } from "#test/find-pages.ts";

const PAGES = [
  pageOf("Rivers and their sand", "The sand moves."),
  pageOf(
    "the sand of the hills.",
    "2 Methods",
    "We weigh sand.",
    "The sand is dry.",
  ),
  pageOf("References", "A book on sand."),
  pageOf("Appendix", "More sand."),
];
const pageAt = (pageIndex: number): PageText | undefined => PAGES[pageIndex];

const CHAPTERS: readonly Chapter[] = [
  { title: "2. Methods", pageIndex: 1, pdfPoint: [0, 690] },
  { title: "References", pageIndex: 2, pdfPoint: null },
  { title: "Appendix", pageIndex: 3, pdfPoint: null },
];

it("puts each hit in its chapter, with the references last", () => {
  const groups = groupsOf(hitsOfWord(PAGES, "sand"), CHAPTERS, pageAt);
  expect(
    groups.map(({ first, count, isReferences, ...group }) => [
      group.kind === "chapter" ? group.title : null,
      first,
      count,
      isReferences,
    ]),
  ).toEqual([
    [null, 0, 3, false],
    ["2. Methods", 3, 2, false],
    ["Appendix", 6, 1, false],
    ["References", 5, 1, true],
  ]);
});

it("groups by page without an outline", () => {
  expect(
    groupsOf(hitsOfWord(PAGES, "sand"), [], pageAt).map(
      ({ pageIndex, first, count }) => [pageIndex, first, count],
    ),
  ).toEqual([
    [0, 0, 2],
    [1, 2, 3],
    [2, 5, 1],
    [3, 6, 1],
  ]);
});

it("finds the start of a chapter in the middle of a page", () => {
  const page = PAGES[1];
  const start = "the sand of the hills.".length;
  const chapter: Chapter = {
    title: "2 Methods",
    pageIndex: 1,
    pdfPoint: [0, 300],
  };
  expect(startOf(chapter, page)).toEqual({ pageIndex: 1, start });
  expect(
    startOf({ ...chapter, title: "Method", pdfPoint: [0, 685] }, page).start,
  ).toBe(start);
  expect(
    startOf({ ...chapter, title: "Nothing", pdfPoint: [0, 685] }, page).start,
  ).toBe(start);
  expect(
    startOf({ ...chapter, title: "Nothing", pdfPoint: null }, page).start,
  ).toBe(0);
});
