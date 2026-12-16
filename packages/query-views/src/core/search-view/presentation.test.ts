import { describe, expect, it } from "vitest";

import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";

import type { Paper, SearchViewState, Shown } from "./model.ts";
import {
  countedShown,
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

import { searchFault } from "#core/search-input/fault.ts";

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
      stale: false,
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

const exact = (count: number) => ({ count, atLeast: false });
const orMore = (count: number) => ({ count, atLeast: true });

const NO_NUMBERS = [
  { kind: "annotation", count: null, atLeast: false },
  { kind: "abstract", count: null, atLeast: false },
];

describe("kindCounts", () => {
  it("shows the count of each kind as the engine states it: exact, or with + when the true number can be more", () => {
    expect(kindCounts(null)).toEqual(NO_NUMBERS);
    expect(
      kindCounts(
        shown({
          search: searchOf([ready("items"), ready("units")], {
            item: exact(2),
            annotation: exact(16),
            abstract: exact(0),
          }),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 16, atLeast: false },
      { kind: "abstract", count: 0, atLeast: false },
    ]);
    expect(
      kindCounts(
        shown({
          search: searchOf([ready("items"), ready("units", true)], {
            item: exact(2),
            annotation: orMore(3),
            abstract: orMore(1),
          }),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 3, atLeast: true },
      { kind: "abstract", count: 1, atLeast: true },
    ]);
  });

  it("gives no number to a count of 0 or more, since the kinds of an index share one window", () => {
    expect(
      kindCounts(
        shown({
          search: searchOf([ready("items"), ready("units", true)], {
            item: exact(2),
            annotation: orMore(40),
            abstract: orMore(0),
          }),
        }),
      ),
    ).toEqual([
      { kind: "annotation", count: 40, atLeast: true },
      { kind: "abstract", count: null, atLeast: false },
    ]);
  });

  it("gives no number to a kind that the engine did not count, such as the kinds of an index that is unavailable, building or updating", () => {
    for (const state of [
      { _tag: "Unavailable", reason: "search-tokenizer" },
      { _tag: "Building", done: 1, total: 9 },
      { _tag: "Ready", updating: true },
    ] as const)
      expect(
        kindCounts(
          shown({
            search: searchOf(
              [ready("items"), { index: "units", state, cut: false }],
              {
                item: exact(2),
              },
            ),
          }),
        ),
      ).toEqual(NO_NUMBERS);
  });
});

describe("liveText of the matches", () => {
  const speak = (search: QuerySearch) =>
    liveText(answered(shown({ more: true, matched: 40, search })));

  it("speaks the matches of each kind that the search read, past the shown page, with + when a count can be more", () => {
    expect(
      speak(
        searchOf([ready("items"), ready("units")], {
          item: exact(2),
          annotation: exact(239),
          abstract: exact(0),
        }),
      ),
    ).toBe("40 papers, 241 matches");
    expect(
      speak(
        searchOf([ready("items"), ready("units", true)], {
          item: exact(2),
          annotation: orMore(239),
          abstract: orMore(0),
        }),
      ),
    ).toBe("40+ papers, 241+ matches");
  });

  it("speaks the matches of the shown papers when an index that the search read has no count", () => {
    expect(
      speak(
        searchOf(
          [
            ready("items"),
            {
              index: "units",
              state: { _tag: "Ready", updating: true },
              cut: false,
            },
          ],
          { item: exact(2) },
        ),
      ),
    ).toBe("40 papers, 3+ matches");
  });
});

describe("the input props from the state", () => {
  it("gives the newest answer as the reading, and the fault of the text only when the reader refused it", () => {
    const rows = shown({ search: searchOf([ready("items")]) });
    expect(readingOf(answered(rows))).toEqual({
      text: "attention",
      search: rows.search,
    });
    expect(readingOf({ _tag: "Empty" })).toBeNull();
    const fault = searchFault("-attention")!;
    expect(
      faultOf({
        _tag: "Faulted",
        ask: { ...rows.ask, text: "-attention" },
        fault,
        shown: rows,
      }),
    ).toBe(fault);
    expect(
      faultOf({
        _tag: "Unread",
        ask: rows.ask,
        code: "source-unavailable",
        shown: rows,
      }),
    ).toBeNull();
  });

  it("keeps the rows of the text before a failed one, marked stale, and shows no count of a kind for them", () => {
    const rows = shown({
      search: searchOf([ready("items"), ready("units")], {
        item: exact(2),
        annotation: exact(16),
        abstract: exact(1),
      }),
    });
    const failures: readonly SearchViewState[] = [
      {
        _tag: "Faulted",
        ask: { ...rows.ask, text: "year:20x5" },
        fault: searchFault("year:20x5")!,
        shown: rows,
      },
      {
        _tag: "Unread",
        ask: rows.ask,
        code: "database-error",
        shown: rows,
      },
    ];
    for (const state of failures) {
      expect(listShown(state)).toEqual({
        _tag: "Rows",
        shown: rows,
        busy: false,
        stale: true,
      });
      expect(kindCounts(countedShown(state))).toEqual(NO_NUMBERS);
    }
    expect(listShown(answered(rows))).toMatchObject({ stale: false });
    expect(kindCounts(countedShown(answered(rows)))).toEqual([
      { kind: "annotation", count: 16, atLeast: false },
      { kind: "abstract", count: 1, atLeast: false },
    ]);
  });
});
