import { describe, expect, it } from "vitest";

import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";

import type { Paper, SearchViewState, Shown } from "./model.ts";
import {
  faultOf,
  focusAfterMore,
  indexLine,
  kindCounts,
  listShown,
  liveText,
  moreHits,
  moreHitsText,
  offersAllKinds,
  pageText,
  readingOf,
} from "./presentation.ts";

import { diagnostic } from "#worker/item-query/contract.ts";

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
  meta: { creators: null, year: null },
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

describe("focusAfterMore", () => {
  it("focuses the first new row, or the last row when the button leaves with no new row, and waits while the button stays", () => {
    expect(focusAfterMore({ from: 3, count: 6, more: true })).toBe(3);
    expect(focusAfterMore({ from: 3, count: 5, more: false })).toBe(3);
    expect(focusAfterMore({ from: 3, count: 3, more: false })).toBe(2);
    expect(focusAfterMore({ from: 3, count: 3, more: true })).toBeNull();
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

describe("offersAllKinds", () => {
  it("offers to search all kinds only while a kind is pressed", () => {
    expect(offersAllKinds(shown({ papers: [] }))).toBe(false);
    expect(
      offersAllKinds(
        shown({
          papers: [],
          ask: { text: "attention", kinds: ["abstract"], sort: "relevance" },
        }),
      ),
    ).toBe(true);
  });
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

  it("speaks the index line for an answer with no paper while an index that the search read is unavailable or building", () => {
    const emptyWith = (indexes: readonly SearchIndexCoverage[]) =>
      liveText(
        answered(
          shown({
            papers: [],
            matched: 0,
            search: {
              terms: [],
              conditions: [],
              filter: null,
              rest: null,
              hints: [],
              indexes,
            },
          }),
        ),
      );
    expect(
      emptyWith([
        ready("items"),
        {
          index: "units",
          state: { _tag: "Unavailable", reason: "search-tokenizer" },
          cut: false,
        },
      ]),
    ).toBe(
      "To search annotations and abstracts on this device, install or update ZotLit Resource Pack.",
    );
    const building = (done: number, total: number) =>
      emptyWith([
        ready("items"),
        {
          index: "units",
          state: { _tag: "Building", done, total },
          cut: false,
        },
      ]);
    expect(building(4, 40)).toBe(
      "Indexing your library. Results come as it builds.",
    );
    expect(building(4, 40)).toBe(building(36, 41));
    expect(
      emptyWith([
        {
          index: "items",
          state: { _tag: "Ready", updating: true },
          cut: false,
        },
        ready("units", true),
      ]),
    ).toBe("No papers found");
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

  it("shows the empty answer with its hint only when each index that the search read is ready, and else only the index line", () => {
    const emptyWith = (indexes: readonly SearchIndexCoverage[]) =>
      listShown(
        answered(shown({ papers: [], matched: 0, search: searchOf(indexes) })),
      )._tag;
    const building: SearchIndexCoverage = {
      index: "units",
      state: { _tag: "Building", done: 4, total: 40 },
      cut: false,
    };
    const unavailable: SearchIndexCoverage = {
      index: "units",
      state: { _tag: "Unavailable", reason: "search-tokenizer" },
      cut: false,
    };
    expect(emptyWith([ready("items"), ready("units")])).toBe("NothingFound");
    expect(
      emptyWith([
        {
          index: "items",
          state: { _tag: "Ready", updating: true },
          cut: false,
        },
        ready("units"),
      ]),
    ).toBe("NothingFound");
    expect(emptyWith([ready("items"), ready("units", true)])).toBe(
      "NothingFound",
    );
    expect(emptyWith([ready("items"), building])).toBe("Blank");
    expect(emptyWith([ready("items"), unavailable])).toBe("Blank");
  });
});

const searchOf = (
  indexes: readonly SearchIndexCoverage[],
  found?: QuerySearch["found"],
): QuerySearch => ({
  terms: [],
  conditions: [],
  filter: null,
  rest: null,
  hints: [],
  indexes,
  ...(found && { found }),
});

describe("kindCounts", () => {
  it("gives each kind of the kind row its count, as at least while its index is cut or building", () => {
    expect(kindCounts(null)).toEqual([
      { kind: "annotation", count: null, atLeast: false },
      { kind: "abstract", count: null, atLeast: false },
    ]);
    const found = { item: 2, annotation: 16, abstract: 7 };
    expect(
      kindCounts(
        shown({ search: searchOf([ready("items"), ready("units")], found) }),
      ),
    ).toEqual([
      { kind: "annotation", count: 16, atLeast: false },
      { kind: "abstract", count: 7, atLeast: false },
    ]);
    expect(
      kindCounts(
        shown({
          search: searchOf(
            [
              ready("items", true),
              {
                index: "units",
                state: { _tag: "Building", done: 1, total: 9 },
                cut: false,
              },
            ],
            { annotation: 3 },
          ),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 3, atLeast: true },
      { kind: "abstract", count: null, atLeast: false },
    ]);
  });

  it("gives no number to a kind that counts 0 in an index that is cut or building, since the kinds share one window of that index", () => {
    expect(
      kindCounts(
        shown({
          search: searchOf([ready("items"), ready("units", true)], {
            annotation: 40,
            abstract: 0,
          }),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 40, atLeast: true },
      { kind: "abstract", count: null, atLeast: false },
    ]);
    expect(
      kindCounts(
        shown({
          search: searchOf([ready("items"), ready("units")], {
            annotation: 40,
            abstract: 0,
          }),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 40, atLeast: false },
      { kind: "abstract", count: 0, atLeast: false },
    ]);
  });

  it("gives no number to a kind that the search did not count, such as the kinds of an index that is unavailable", () => {
    expect(
      kindCounts(
        shown({
          search: searchOf(
            [
              ready("items"),
              {
                index: "units",
                state: { _tag: "Unavailable", reason: "search-tokenizer" },
                cut: false,
              },
            ],
            { item: 2 },
          ),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: null, atLeast: false },
      { kind: "abstract", count: null, atLeast: false },
    ]);
  });

  it("speaks the matches of each kind that the search read, past the shown page", () => {
    expect(
      liveText(
        answered(
          shown({
            more: true,
            matched: 40,
            search: searchOf([ready("items"), ready("units")], {
              item: 2,
              annotation: 239,
            }),
          }),
        ),
      ),
    ).toBe("40 papers, 241 matches");
  });
});

describe("the input props from the state", () => {
  it("gives the newest answer as the reading, and the fault of a failed answer with its part of the text", () => {
    const rows = shown({ search: searchOf([ready("items")]) });
    expect(readingOf(answered(rows))).toEqual({
      text: "attention",
      search: rows.search,
    });
    expect(readingOf({ _tag: "Empty" })).toBeNull();
    const fault = {
      ...diagnostic("invalid-argument", "OR joins two terms."),
      location: { argument: "search", span: { from: 10, to: 12 } },
    };
    expect(
      faultOf({
        _tag: "Faulted",
        ask: { ...rows.ask, text: "attention OR" },
        fault,
        shown: rows,
      }),
    ).toEqual({
      text: "attention OR",
      message: "OR joins two terms.",
      hint: fault.hint,
      span: { from: 10, to: 12 },
    });
  });
});
