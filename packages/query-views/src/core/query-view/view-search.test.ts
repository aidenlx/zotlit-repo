import { describe, expect, it } from "vitest";

import {
  matchParts,
  matchPlace,
  readMatches,
  searchCoverageNote,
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
  });

  it("keeps a match of a kind or a field that the view does not know, and leaves out an entry that is no match", () => {
    const { key: _key, ...shown } = MATCH;
    expect(
      readMatches([
        { ...MATCH, kind: "note", field: "body" },
        MATCH,
        { kind: "item", field: "title" },
      ]),
    ).toEqual([{ ...shown, kind: "note", field: "body" }, shown]);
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

describe("searchCoverageNote", () => {
  const ready = { _tag: "Ready", updating: false } as const;

  it("says nothing when each index read gave every match", () => {
    expect(searchCoverageNote([], 1)).toBeNull();
    expect(
      searchCoverageNote(
        [
          { index: "items", state: ready, cut: false },
          { index: "units", state: ready, cut: false },
        ],
        1,
      ),
    ).toBeNull();
  });

  it("gives each cause of a cut its own advice", () => {
    const units = { index: "units", state: ready, cut: true } as const;
    expect(searchCoverageNote([units], 16)?.text).toBe(
      "The search index of annotations, notes and abstracts has more matches than this search read, so rows can be missing. Add a word or a condition to narrow the search.",
    );
    expect(
      searchCoverageNote([{ ...units, droppedTerms: true }], 17)?.text,
    ).toBe(
      "This search has 17 terms, and the search index of annotations, notes and abstracts reads only the first 16, so the rows can differ from the rows of all the terms. Use 16 terms or fewer: an added word does not help.",
    );
    expect(searchCoverageNote([{ ...units, longPhrase: true }], 1)?.text).toBe(
      "A phrase of this search has more than 16 words (16 characters in Chinese, Japanese or Korean), and the search index of annotations, notes and abstracts reads only its first 16, so the rows can differ from the rows of the whole phrase. Write a shorter phrase.",
    );
  });

  it("names the state that leaves out the most rows, and the indexes in it", () => {
    expect(
      searchCoverageNote(
        [
          {
            index: "items",
            state: { _tag: "Ready", updating: true },
            cut: true,
          },
          {
            index: "units",
            state: { _tag: "Building", done: 1200, total: 7000 },
            cut: false,
          },
        ],
        1,
      ),
    ).toEqual({
      kind: "building",
      text: "ZotLit is building the search index of annotations, notes and abstracts: 1200 of 7000 records are in it. Until it is complete, rows can be missing, and this view updates by itself.",
    });
    expect(
      searchCoverageNote(
        [
          { index: "items", state: ready, cut: true },
          {
            index: "units",
            state: { _tag: "Ready", updating: true },
            cut: true,
          },
        ],
        1,
      ),
    ).toEqual({
      kind: "cut",
      text: "The search index of items, annotations, notes and abstracts has more matches than this search read, so rows can be missing. Add a word or a condition to narrow the search.",
    });
    expect(
      searchCoverageNote(
        [
          {
            index: "items",
            state: { _tag: "Ready", updating: true },
            cut: false,
          },
        ],
        1,
      )?.kind,
    ).toBe("updating");
  });

  it("says which rows are missing when the device has no search component or an index could not be built, and what to do", () => {
    expect(
      searchCoverageNote(
        [
          {
            index: "items",
            state: { _tag: "Unavailable", reason: "search-tokenizer" },
            cut: false,
          },
          {
            index: "units",
            state: { _tag: "Unavailable", reason: "search-tokenizer" },
            cut: false,
          },
        ],
        1,
      ),
    ).toEqual({
      kind: "unavailable",
      text: "Rows that match in items, annotations, notes and abstracts are missing because this device cannot search them. To search items, annotations, notes and abstracts on this device, install or update ZotLit Resource Pack.",
    });
    expect(
      searchCoverageNote(
        [
          {
            index: "units",
            state: { _tag: "Unavailable", reason: "search-tokenizer" },
            cut: false,
          },
        ],
        1,
      )?.text,
    ).toContain(
      "To search annotations, notes and abstracts on this device, install or update ZotLit Resource Pack.",
    );
    expect(
      searchCoverageNote(
        [
          {
            index: "units",
            state: { _tag: "Unavailable", reason: "index" },
            cut: false,
          },
        ],
        1,
      )?.text,
    ).toBe(
      "Rows that match in annotations, notes and abstracts are missing because the search index could not be built. The Search index row in ZotLit's settings says why.",
    );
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

  it("gives a general place to a match of a kind or a field that the view does not know", () => {
    expect(matchPlace({ ...MATCH, kind: "page", field: "text" })).toBe(
      "Match, p. 12",
    );
    const { pageLabel: _page, ...noPage } = MATCH;
    expect(matchPlace({ ...noPage, kind: "note", field: "note" })).toBe(
      "Match",
    );
    expect(matchPlace({ ...noPage, kind: "item", field: "publisher" })).toBe(
      "Match",
    );
  });
});
