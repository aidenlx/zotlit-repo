import { expect, it } from "vitest";

import type { AnchorChar } from "./page-run.ts";
import { termRuns } from "./terms.ts";

const charsOf = (...lines: string[]): AnchorChar[] =>
  lines.flatMap((line) => {
    const chars = Array.from(line.replaceAll(" ", ""));
    let column = 0;
    return chars.map((c, at): AnchorChar => {
      column = line.indexOf(c, column) + 1;
      const lineBreakAfter = at === chars.length - 1;
      return {
        c,
        rect: [0, 0, 0, 0],
        fontName: "Times",
        clipped: false,
        spaceAfter: line[column] === " ",
        lineBreakAfter,
        ignorable: lineBreakAfter && c === "-",
      };
    });
  });

function found(pages: readonly AnchorChar[][], terms: readonly string[]) {
  const [first, ...more] = pages.map(({ length }, pageIndex) => ({
    pageIndex,
    start: 0,
    end: length,
  }));
  return termRuns(
    [first!, ...more],
    terms,
    (pageIndex) => pages[pageIndex]!,
  ).map(({ pageIndex, start, end }) =>
    pages[pageIndex]!.slice(start, end)
      .map(({ c }) => c)
      .join(""),
  );
}

it.for<[string, readonly AnchorChar[][], string[], string[]]>([
  [
    "the word and not the letters inside another word",
    [charsOf("separate rates of the rate")],
    ["rate"],
    ["rate"],
  ],
  [
    "the letters inside a word when no word is the term",
    [charsOf("large networks")],
    ["etwork"],
    ["etwork"],
  ],
  [
    "a word over a line end",
    [charsOf("each environ-", "ment that")],
    ["Environment"],
    ["environ-ment"],
  ],
  [
    "a word with no space beside it",
    [charsOf("城市地下水的污染")],
    ["地下水"],
    ["地下水"],
  ],
  [
    "a Korean word with its particle",
    [charsOf("검출된 검체를 대상으로")],
    ["검체"],
    ["검체"],
  ],
  [
    "terms that overlap one time",
    [charsOf("a deep learning model")],
    ["deep learning", "learning model"],
    ["deeplearningmodel"],
  ],
  [
    "a term over a page end on both pages",
    [charsOf("of deep"), charsOf("learning is")],
    ["deep learning"],
    ["deep", "learning"],
  ],
])("marks %s", ([, pages, terms, marked]) => {
  expect(found(pages, terms)).toEqual(marked);
});
