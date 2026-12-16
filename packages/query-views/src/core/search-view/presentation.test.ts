import { describe, expect, it } from "vitest";

import type { SearchIndexCoverage } from "@zotlit/item-query";

import type { Paper, SearchViewState, Shown } from "./model.ts";
import {
  indexLine,
  listShown,
  liveText,
  moreHits,
  moreHitsText,
  pageText,
} from "./presentation.ts";

const ready = (index: "items" | "units", cut = false): SearchIndexCoverage => ({
  index,
  state: { _tag: "Ready", updating: false },
  cut,
});

describe("indexLine", () => {
  it("says the most pressing state of the indexes that the search read", () => {
    expect(indexLine([ready("items"), ready("units")])).toBeNull();
    expect(indexLine([ready("items"), ready("units", true)])).toEqual({
      _tag: "Cut",
    });
    expect(
      indexLine([
        { index: "items", state: { _tag: "Ready", updating: true }, cut: true },
        ready("units"),
      ]),
    ).toEqual({ _tag: "Updating" });
    expect(
      indexLine([
        ready("items"),
        {
          index: "units",
          state: { _tag: "Building", done: 40, total: 400 },
          cut: false,
        },
      ]),
    ).toEqual({ _tag: "Building", done: 40, total: 400 });
    expect(
      indexLine([
        {
          index: "items",
          state: { _tag: "Building", done: 1, total: 9 },
          cut: false,
        },
        {
          index: "units",
          state: { _tag: "Unavailable", reason: "search-tokenizer" },
          cut: false,
        },
      ]),
    ).toEqual({ _tag: "Unavailable", reason: "search-tokenizer" });
  });
});

describe("pageText", () => {
  it("writes p. with a no-break space and a page range with an en dash", () => {
    expect(pageText("12")).toBe("p.\u{a0}12");
    expect(pageText("12-13")).toBe("p.\u{a0}12–13");
    expect(pageText("iv - vi")).toBe("p.\u{a0}iv - vi");
  });
});

const paper = (over: Partial<Paper>): Paper => ({
  key: "P",
  title: { text: "T", ranges: [] },
  meta: "",
  pdf: false,
  matchCount: 6,
  hits: [],
  listed: 3,
  exhausted: false,
  ...over,
});

function moreTextOf(of: Paper): string | null {
  const more = moreHits(of);
  return more && moreHitsText(more);
}

describe("moreHits", () => {
  it("offers the next matches of a paper, at most one read at a time", () => {
    expect(moreHits(paper({}))).toEqual({ show: 3, left: 3 });
    expect(moreTextOf(paper({ matchCount: 44 }))).toBe(
      "Show 20 more · 41 left",
    );
    expect(moreTextOf(paper({ matchCount: 4 }))).toBe("Show 1 more");
    expect(moreHits(paper({ exhausted: true }))).toBeNull();
  });
});

const shown = (over: Partial<Shown>): Shown => ({
  ask: { text: "attention", kinds: [], sort: "relevance" },
  papers: [paper({ matchCount: 2 }), paper({ key: "Q", matchCount: 1 })],
  search: null,
  matched: 2,
  more: false,
  ...over,
});

const answered = (of: Shown): SearchViewState => ({
  _tag: "Answered",
  ask: of.ask,
  shown: of,
});

describe("liveText", () => {
  it("speaks the count of papers and matches once the answer settles, as a lower bound when the read was cut", () => {
    expect(liveText(answered(shown({})))).toBe("2 papers, 3 matches");
    expect(liveText(answered(shown({ more: true, matched: 40 })))).toBe(
      "40 papers, 3+ matches",
    );
    expect(
      liveText(
        answered(
          shown({
            search: {
              terms: [],
              conditions: [],
              filter: null,
              rest: null,
              hints: [],
              indexes: [ready("units", true)],
            },
          }),
        ),
      ),
    ).toBe("2+ papers, 3+ matches");
    expect(liveText(answered(shown({ papers: [], matched: 0 })))).toBe(
      "No papers found",
    );
    expect(
      liveText({ _tag: "Asking", ask: shown({}).ask, shown: shown({}) }),
    ).toBeNull();
  });
});

describe("listShown", () => {
  it("keeps the rows of the last answer in a pending or failed state", () => {
    const rows = shown({});
    expect(listShown({ _tag: "Empty" })).toEqual({ _tag: "Help" });
    expect(listShown({ _tag: "Asking", ask: rows.ask, shown: null })).toEqual({
      _tag: "Blank",
    });
    expect(listShown({ _tag: "Asking", ask: rows.ask, shown: rows })).toEqual({
      _tag: "Rows",
      shown: rows,
      busy: true,
    });
    expect(
      listShown({
        _tag: "Answered",
        ask: rows.ask,
        shown: shown({ papers: [] }),
      }),
    ).toMatchObject({ _tag: "NothingFound" });
  });
});
