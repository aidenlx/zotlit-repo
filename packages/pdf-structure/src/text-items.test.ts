import type { PdfJsTextItem } from "#text-items.ts";
import { expect, it } from "vitest";

import { pageEndsInBlocks } from "#text-items.ts";

const item = (
  str: string,
  [x, y]: readonly [x: number, y: number],
  facts: Partial<PdfJsTextItem> = {},
): PdfJsTextItem => ({
  str,
  dir: "ltr",
  transform: [10, 0, 0, 10, x, y],
  width: str.length * 5,
  height: str === "" ? 0 : 10,
  hasEOL: false,
  ...facts,
});

const pagesOf = (pages: readonly (readonly PdfJsTextItem[])[]) =>
  pages.map(async (items) => ({ items, view: [0, 0, 612, 792], rotate: 0 }));

const BODIES = ["Water is wet.", "Stones are hard.", "Sand is dry."];

it.for([
  {
    what: "a head with no line end before the text below it",
    itemsWith: (body: string) => [
      item("Journal of Rivers", [72, 750]),
      item(body, [72, 700], { hasEOL: true }),
    ],
    furniture: [0],
  },
  {
    what: "a head above text that goes down the page",
    itemsWith: (body: string) => [
      item("Journal of Rivers", [72, 750]),
      item(body, [500, 745], { dir: "ttb", width: 10, height: 600 }),
    ],
    furniture: [0],
  },
  {
    what: "the empty items of the line of a foot",
    itemsWith: (body: string) => [
      item(body, [72, 700], { hasEOL: true }),
      item("Journal of Rivers", [72, 30]),
      item("", [157, 30], { hasEOL: true }),
    ],
    furniture: [1, 2],
  },
  {
    what: "a page number with its digits drawn from right to left",
    itemsWith: (body: string, page: number) => [
      item(body, [72, 700], { hasEOL: true }),
      ...Array.from(`·${689 + page}·`, (mark, at) =>
        item(mark, [72 + 5 * at, 30]),
      ).toReversed(),
    ],
    furniture: [1, 2, 3, 4, 5],
  },
  {
    what: "a page number drawn before the text at its left",
    itemsWith: (body: string, page: number) => [
      item(`${401 + page}`, [516, 28.7]),
      item("doi.org/10.17843/rpmesp.424.14992", [348, 28.6]),
      item(body, [72, 700]),
    ],
    furniture: [0, 1],
  },
])("leaves out $what", async ({ itemsWith, furniture }) => {
  const ends = await Promise.all(
    pageEndsInBlocks(pagesOf(BODIES.map(itemsWith))),
  );
  const asPrinted = { before: new Set(furniture), after: new Set(furniture) };
  expect(ends).toEqual([[asPrinted], [asPrinted]]);
});

const line = (
  text: string,
  { x = 72, y, size = 10 }: { x?: number; y: number; size?: number },
): PdfJsTextItem =>
  item(text, [x, y], {
    transform: [size, 0, 0, size, x, y],
    height: size,
    hasEOL: true,
  });

const NOTE = "1 A note.";
const NEXT_PAGE = [line("sea is deep.", { y: 700 })];

it.for([
  {
    what: "past a note and a caption",
    page: [
      line("Water runs to the", { y: 700 }),
      line(NOTE, { y: 40, size: 8 }),
    ],
    nextPage: [line("Fig. 1 A map.", { y: 720, size: 8 }), ...NEXT_PAGE],
    past: { before: new Set([1]), after: new Set([0]) },
  },
  {
    what: "past a note, after a line with a larger sign",
    page: [
      line("Water runs to", { y: 700 }),
      item("∑", [72, 680], { height: 14 }),
      line("the rivers and to the", { x: 90, y: 680 }),
      line(NOTE, { y: 40, size: 8 }),
    ],
    nextPage: NEXT_PAGE,
    past: { before: new Set([3]), after: new Set<number>() },
  },
  {
    what: "past a note on a page that starts with a caption",
    page: [
      line("Fig. 1 A map.", { y: 720, size: 8 }),
      line("Water runs to the", { y: 700 }),
      line(NOTE, { y: 40, size: 8 }),
    ],
    nextPage: NEXT_PAGE,
    past: { before: new Set([2]), after: new Set<number>() },
  },
  {
    what: "past a note in the column beside a caption of the size of the body",
    page: [
      line("Fig. 1 A map.", { y: 100 }),
      line("Water runs to the", { x: 320, y: 700 }),
      line(NOTE, { x: 320, y: 40, size: 8 }),
    ],
    nextPage: NEXT_PAGE,
    past: { before: new Set([2]), after: new Set<number>() },
  },
  {
    what: "only as printed after a caption with lines of 10 and 10.02 points",
    page: [
      line("Fig. 1 A map of the", { y: 700 }),
      line("rivers that run to the", { y: 688, size: 10.02 }),
      line(NOTE, { y: 40, size: 8 }),
    ],
    nextPage: NEXT_PAGE,
    past: null,
  },
])("reads a page end $what", async ({ page, nextPage, past }) => {
  const [readings] = await Promise.all(
    pageEndsInBlocks(pagesOf([page, nextPage])),
  );
  const asPrinted = { before: new Set(), after: new Set() };
  expect(readings).toEqual(past === null ? [asPrinted] : [past, asPrinted]);
});

it("finds the head of a chapter that has its first pages in the block before", async () => {
  const pageCount = 26;
  const chapterStart = 22;
  const pages = pagesOf(
    Array.from({ length: pageCount }, (_, page) => [
      item(
        page < chapterStart ? `Opening ${"i".repeat(page)}` : "Rivers",
        [72, 750],
        { hasEOL: true },
      ),
      item(`Text ${"a".repeat(page)}.`, [72, 700]),
    ]),
  );
  const ends = await Promise.all(pageEndsInBlocks(pages));
  const asPrinted = { before: new Set([0]), after: new Set([0]) };
  expect(ends.slice(chapterStart)).toEqual(
    Array.from({ length: pageCount - 1 - chapterStart }, () => [asPrinted]),
  );
});
