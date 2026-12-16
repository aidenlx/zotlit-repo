import { describe, expect, it } from "vitest";

import {
  matchParts,
  matchPlace,
  readMatches,
  searchHasWord,
} from "./view-search.ts";

const MATCH = {
  kind: "annotation",
  key: "ANN2HGHT",
  field: "comment",
  pageLabel: "12",
  snippet: "…sampling bias in the review",
  ranges: [
    [1, 9],
    [22, 28],
  ],
} as const;

describe("searchHasWord", () => {
  it("is true for a search with a word or a phrase to find", () => {
    expect(searchHasWord("memory")).toBe(true);
    expect(searchHasWord('"working memory" tag:review')).toBe(true);
    expect(searchHasWord("author:Posner memory OR attention")).toBe(true);
    expect(searchHasWord("研究方法")).toBe(true);
  });

  it("is false for no search, only conditions, only excluded words and only punctuation", () => {
    expect(searchHasWord(undefined)).toBe(false);
    expect(searchHasWord("tag:review color:red")).toBe(false);
    expect(searchHasWord("-memory tag:review")).toBe(false);
    expect(searchHasWord("- ( )")).toBe(false);
  });
});

describe("readMatches", () => {
  it("reads the matches of a row as the engine gives them", () => {
    const { key: _key, ...shown } = MATCH;
    expect(readMatches([MATCH])).toEqual([shown]);
  });

  it("reads no matches from a value of another shape", () => {
    expect(readMatches(undefined)).toBeNull();
    expect(readMatches("sampling")).toBeNull();
    expect(readMatches([{ ...MATCH, field: "notes" }])).toBeNull();
  });
});

describe("matchParts", () => {
  it("splits the snippet at the ranges that the search marked", () => {
    expect(matchParts(MATCH)).toEqual([
      { text: "…", marked: false },
      { text: "sampling", marked: true },
      { text: " bias in the ", marked: false },
      { text: "review", marked: true },
    ]);
  });

  it("marks nothing outside the snippet and no text two times", () => {
    expect(
      matchParts({
        ...MATCH,
        snippet: "memory",
        ranges: [
          [0, 3],
          [2, 4],
          [5, 40],
        ],
      }),
    ).toEqual([
      { text: "mem", marked: true },
      { text: "o", marked: true },
      { text: "r", marked: false },
      { text: "y", marked: true },
    ]);
  });
});

describe("matchPlace", () => {
  it("names the field of the match, with the page of an annotation", () => {
    expect(matchPlace(MATCH)).toBe("Comment, p. 12");
    expect(matchPlace({ ...MATCH, kind: "item", field: "title" })).toBe(
      "Title, p. 12",
    );
    const { pageLabel: _page, ...noPage } = MATCH;
    expect(matchPlace({ ...noPage, kind: "abstract", field: "abstract" })).toBe(
      "Abstract",
    );
  });
});
