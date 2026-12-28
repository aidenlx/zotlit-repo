import type { PdfJsTextItem } from "#text-items.ts";
import { expect, it } from "vitest";

import { furnitureItemsByPage, furnitureItemsInBlocks } from "#text-items.ts";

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
])("finds $what", ({ itemsWith, furniture }) => {
  const pages = BODIES.map((body, page) => ({
    items: itemsWith(body, page),
    view: [0, 0, 612, 792],
    rotate: 0,
  }));
  expect(furnitureItemsByPage(pages)).toEqual(
    BODIES.map(() => new Set(furniture)),
  );
});

it("finds the head of a chapter that has its first pages in the block before", async () => {
  const pageCount = 26;
  const chapterStart = 22;
  const pages = Array.from({ length: pageCount }, async (_, page) => ({
    items: [
      item(
        page < chapterStart ? `Opening ${"i".repeat(page)}` : "Rivers",
        [72, 750],
        { hasEOL: true },
      ),
      item(`Text ${"a".repeat(page)}`, [72, 700]),
    ],
    view: [0, 0, 612, 792],
    rotate: 0,
  }));
  const furniture = await Promise.all(furnitureItemsInBlocks(pages));
  expect(furniture.slice(chapterStart)).toEqual(
    Array.from({ length: pageCount - chapterStart }, () => new Set([0])),
  );
});
