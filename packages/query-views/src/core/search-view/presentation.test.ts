import { describe, expect, it } from "vitest";

import { NO_PDF_TEXT } from "@zotlit/item-query";
import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";

import type { Paper, SearchViewState, Shown } from "./model.ts";
import { askOf, searchViewStep } from "./model.ts";
import {
  asksAgain,
  countedShown,
  fieldLine,
  indexLine,
  kindCounts,
  listShown,
  rowsCanComeFromPdfs,
  liveStatus,
  moreHits,
} from "./presentation.ts";

import { searchFault } from "#core/search-input/fault.ts";

const READY = { _tag: "Ready", updating: false } as const;
const UPDATING = { _tag: "Ready", updating: true } as const;
const BUILDING = { _tag: "Building", done: 4, total: 40 } as const;
const UNAVAILABLE = {
  _tag: "Unavailable",
  reason: "search-tokenizer",
} as const;

const items = (
  state: SearchIndexCoverage["state"] = READY,
): SearchIndexCoverage => ({ index: "items", state, cut: false });
const units = (
  state: SearchIndexCoverage["state"] = READY,
  over: Partial<SearchIndexCoverage> = {},
): SearchIndexCoverage => ({ index: "units", state, cut: false, ...over });
const pages = (
  state: SearchIndexCoverage["state"] = READY,
): SearchIndexCoverage => ({ index: "pages", state, cut: false });
const citations = (
  state: SearchIndexCoverage["state"] = READY,
): SearchIndexCoverage => ({ index: "citations", state, cut: false });
const CUT = units(READY, { cut: true });
const DROPPED = units(READY, { cut: true, droppedTerms: true });
const DROPPED_CUT = { cause: "terms", terms: 17, limit: 16 };

const TERMS = Array.from({ length: 17 }, (_, at) => ({
  text: `w${at}`,
  quoted: false,
  excluded: false,
}));

const searchOf = (
  indexes: readonly SearchIndexCoverage[],
  found?: QuerySearch["found"],
): QuerySearch => ({
  terms: TERMS.map((term) => [term]),
  conditions: [],
  filter: null,
  rest: null,
  hints: [],
  indexes,
  ...(found && { found }),
});

const paper = (over: Partial<Paper> = {}): Paper => ({
  key: "P",
  title: { text: "T", ranges: [] },
  meta: { creators: null, year: null },
  pdf: false,
  matchCount: 3,
  hits: [],
  listed: 3,
  exhausted: false,
  ...over,
});

const shown = (over: Partial<Shown> = {}): Shown => ({
  ask: askOf({ typed: "attention", kinds: [], sort: "relevance" }),
  papers: [paper()],
  terms: [],
  search: searchOf([items(), units()]),
  matched: 1,
  matchedAtLeast: false,
  more: false,
  ...over,
});
const nothing = (...indexes: readonly SearchIndexCoverage[]) =>
  shown({ papers: [], matched: 0, search: searchOf(indexes) });

const answered = (of: Shown): SearchViewState => ({
  _tag: "Answered",
  ask: of.ask,
  shown: of,
});
const faulted = (of: Shown): SearchViewState => ({
  _tag: "Faulted",
  ask: askOf({ ...of.ask, typed: "year:20x5" }),
  fault: searchFault("year:20x5")!,
  shown: of,
});

const exact = (count: number) => ({ count, atLeast: false });
const orMore = (count: number) => ({ count, atLeast: true });

describe("indexLine", () => {
  it("gives the most pressing state of the indexes that a search read", () => {
    const line = (...indexes: readonly SearchIndexCoverage[]) =>
      indexLine(indexes, TERMS);
    expect({
      ready: line(items(), units()),
      cut: line(items(), CUT),
      "read in part and cut": line({ ...items(), cut: true }, DROPPED),
      "read in part for two reasons": line(
        units(READY, { cut: true, droppedTerms: true, longPhrase: true }),
      ),
      "updating and cut": line(items(UPDATING), CUT),
      "updating and building": line(items(UPDATING), units(BUILDING)),
      "building and unavailable": line(items(BUILDING), units(UNAVAILABLE)),
      "reading PDFs": line(items(), units(), pages(BUILDING)),
      "no PDF search": line(items(), units(), pages(UNAVAILABLE)),
      "citations of PDFs still to read": line(items(), citations(UPDATING)),
      "words and citations": line(items(UPDATING), citations(UPDATING)),
      "no text of the PDFs": line(items(), citations(NO_PDF_TEXT)),
    }).toEqual({
      ready: null,
      cut: { _tag: "Cut", cuts: [{ cause: "matches" }] },
      "read in part and cut": { _tag: "Cut", cuts: [DROPPED_CUT] },
      "read in part for two reasons": {
        _tag: "Cut",
        cuts: [DROPPED_CUT, { cause: "run", limit: 12 }],
      },
      "updating and cut": { _tag: "Updating" },
      "updating and building": BUILDING,
      "building and unavailable": UNAVAILABLE,
      "reading PDFs": null,
      "no PDF search": null,
      "citations of PDFs still to read": { _tag: "ReadingPdfs" },
      "words and citations": { _tag: "Updating" },
      "no text of the PDFs": NO_PDF_TEXT,
    });
  });
});

describe("asksAgain", () => {
  it.each([
    ["the citations update", citations(UPDATING), true],
    ["the citations are complete", citations(), false],
    ["the source has no text of the PDFs", citations(NO_PDF_TEXT), false],
    ["the units build", units(BUILDING), true],
    ["the units update", units(UPDATING), false],
  ])("when %s", (_, coverage, again) => {
    expect(asksAgain([items(), coverage])).toBe(again);
  });
});

describe("listShown and fieldLine", () => {
  it("says that nothing matches only for an answer that each index read whole, and keeps the last answer, marked stale, after a failed text", () => {
    const seen = (state: SearchViewState) => {
      const list = listShown(state);
      return [
        list._tag,
        "stale" in list && list.stale,
        fieldLine(state)?._tag ?? null,
      ];
    };
    const { ask } = shown();
    expect({
      "empty field": seen({ _tag: "Empty" }),
      "first read": seen({ _tag: "Asking", ask, shown: null }),
      "next read": seen({ _tag: "Asking", ask, shown: shown() }),
      papers: seen(answered(shown())),
      "papers of a part": seen(
        answered(shown({ search: searchOf([items(), DROPPED]) })),
      ),
      "no paper": seen(answered(nothing(items(), units()))),
      "no paper in a part": seen(answered(nothing(items(), DROPPED))),
      "no paper while an index builds": seen(
        answered(nothing(items(), units(BUILDING))),
      ),
      "no paper with no text of the PDFs": seen(
        answered(nothing(citations(NO_PDF_TEXT))),
      ),
      "failed text after papers": seen(faulted(shown())),
      "failed read after no paper": seen({
        _tag: "Unread",
        ask,
        code: "database-error",
        shown: nothing(items(), units()),
      }),
    }).toEqual({
      "empty field": ["Help", false, null],
      "first read": ["Blank", false, null],
      "next read": ["Rows", false, null],
      papers: ["Rows", false, null],
      "papers of a part": ["Rows", false, "Index"],
      "no paper": ["NothingFound", false, null],
      "no paper in a part": ["Cut", false, null],
      "no paper while an index builds": ["Blank", false, "Index"],
      "no paper with no text of the PDFs": ["Blank", false, "Index"],
      "failed text after papers": ["Rows", true, null],
      "failed read after no paper": ["NothingFound", true, "Failed"],
    });
  });
});

it("keeps the line and the counts of the last whole answer while the first rows of the next one stand", () => {
  const steps = (last: Shown) => {
    const next = askOf({ typed: "attentio", kinds: [], sort: "relevance" });
    const asked = searchViewStep(answered(last), { _tag: "Asked", ask: next });
    const first = searchViewStep(asked, {
      _tag: "Previewed",
      shown: shown({ ask: next }),
    });
    const again = searchViewStep(first, {
      _tag: "Asked",
      ask: askOf({ typed: "attent", kinds: [], sort: "relevance" }),
    });
    expect(
      [asked, first, again].map((state) => countedShown(state)?.ask.typed),
    ).toEqual(["attention", "attention", "attention"]);
    return [asked, first, again].map((state) => fieldLine(state)?._tag ?? null);
  };
  expect({
    cut: steps(shown({ search: searchOf([items(), DROPPED]) })),
    whole: steps(shown()),
  }).toEqual({
    cut: ["Index", "Index", "Index"],
    whole: [null, null, null],
  });
});

it("says that the library downloads before all else, and speaks no count of it", () => {
  const { ask } = shown();
  const download = { text: "40 of 900", syncing: true };
  const said = (state: SearchViewState) => [
    fieldLine(state, download),
    liveStatus(state, false, true),
  ];
  const downloading = [
    { _tag: "Downloading", download },
    { _tag: "Downloading" },
  ];
  expect({
    "empty field": said({ _tag: "Empty" }),
    "first read": said({ _tag: "Asking", ask, shown: null }),
    "failed read": said({
      _tag: "Unread",
      ask,
      code: "database-error",
      shown: null,
    }),
  }).toEqual({
    "empty field": downloading,
    "first read": downloading,
    "failed read": downloading,
  });
});

describe("an answer with no paper", () => {
  it("claims nothing for an unfinished value, and until the answer to the text that finishes it", () => {
    const askTyped = (marked: string) =>
      askOf({
        typed: marked.replace("|", ""),
        caret: marked.indexOf("|"),
        kinds: [],
        sort: "relevance",
      });
    const none = (
      typed: string,
      ...indexes: readonly SearchIndexCoverage[]
    ) => ({
      ...nothing(...indexes),
      ask: askTyped(typed),
    });
    const said = (state: SearchViewState, unfinished: boolean) => [
      listShown(state, unfinished)._tag,
      liveStatus(state, unfinished)?._tag ?? null,
    ];
    const start = none("tag:me| author:Miller", items());
    const next = (typed: string): SearchViewState => ({
      _tag: "Asking",
      ask: askTyped(typed),
      shown: start,
    });
    expect({
      "no value": said(answered(none("par|", items(), units())), false),
      "an unfinished value": said(answered(start), true),
      "an unfinished value with no index": said(
        answered(none("par tag:me|", items(), units(UNAVAILABLE))),
        true,
      ),
      "an unfinished value with papers": said(answered(shown()), true),
      "a closed popup": said(answered(start), false),
      "the same text again": said(next("tag:me| author:Miller"), false),
      "a finished value": said(next("tag:method | author:Miller"), false),
    }).toEqual({
      "no value": ["NothingFound", "Nothing"],
      "an unfinished value": ["Blank", null],
      "an unfinished value with no index": ["Blank", "Index"],
      "an unfinished value with papers": ["Rows", "Found"],
      "a closed popup": ["NothingFound", "Nothing"],
      "the same text again": ["NothingFound", null],
      "a finished value": ["Blank", null],
    });
  });
});

describe("rowsCanComeFromPdfs", () => {
  it("holds for papers that words or a citation condition found, and not for a year or no paper", () => {
    const of = (typed: string, ...indexes: readonly SearchIndexCoverage[]) =>
      shown({
        ask: askOf({ typed, kinds: [], sort: "relevance" }),
        search: searchOf(indexes),
      });
    const cites = of("cites:marsh2014", items(), citations(READY));
    expect({
      words: rowsCanComeFromPdfs(answered(of("rivers", items(), units()))),
      cites: rowsCanComeFromPdfs(answered(cites)),
      year: rowsCanComeFromPdfs(answered(of("year:2014", items()))),
      "no paper": rowsCanComeFromPdfs(
        answered({ ...cites, papers: [], matched: 0 }),
      ),
    }).toEqual({ words: true, cites: true, year: false, "no paper": false });
  });
});

describe("liveStatus", () => {
  it("gives the outcome of an answer, with a match total only when the view can know it", () => {
    const counts = {
      item: exact(2),
      annotation: exact(239),
      abstract: exact(0),
    };
    const again = shown();
    const page = (search: QuerySearch) =>
      liveStatus(answered(shown({ matched: 40, more: true, search })));
    const whole = (search: QuerySearch) =>
      liveStatus(answered(shown({ search })));
    expect({
      "empty field": liveStatus({ _tag: "Empty" }),
      "failed text": liveStatus(faulted(shown())),
      reading: liveStatus({
        _tag: "Asking",
        ask: shown().ask,
        shown: shown(),
      }),
      "reading the same search again": liveStatus({
        _tag: "Asking",
        ask: again.ask,
        shown: again,
      }),
      "no paper": liveStatus(answered(nothing(items(), units()))),
      "no paper in a part": liveStatus(answered(nothing(items(), DROPPED))),
      "no paper while an index builds": liveStatus(
        answered(nothing(items(), units(BUILDING))),
      ),
      "no paper with an index unavailable": liveStatus(
        answered(nothing(items(), units(UNAVAILABLE))),
      ),
      "each kind counted": page(searchOf([items(), units()], counts)),
      "words and a citation": page(
        searchOf([items(), units(), citations()], counts),
      ),
      "a full window": page(searchOf([items(), CUT], counts)),
      "a full window for a short word": page(
        searchOf(
          [items(), units(READY, { cut: true, wordStartLetters: 4 })],
          counts,
        ),
      ),
      "a part": page(searchOf([items(), DROPPED])),
      "papers while an index builds": whole(
        searchOf([items(), units(BUILDING)], { item: exact(2) }),
      ),
      "each paper while an index updates": whole(
        searchOf([items(), units(UPDATING)], { item: exact(2) }),
      ),
      "conditions only": liveStatus(
        answered(
          shown({
            ask: askOf({ typed: "color:red", kinds: [], sort: "relevance" }),
            papers: [paper({ matchCount: 0 })],
            matchedAtLeast: true,
          }),
        ),
      ),
    }).toEqual({
      "empty field": { _tag: "Silent" },
      "failed text": { _tag: "Silent" },
      reading: null,
      "reading the same search again": {
        _tag: "Found",
        papers: exact(1),
        matches: exact(3),
      },
      "no paper": { _tag: "Nothing" },
      "no paper in a part": { _tag: "Cut", cuts: [DROPPED_CUT] },
      "no paper while an index builds": { _tag: "Building" },
      "no paper with an index unavailable": {
        _tag: "Index",
        line: UNAVAILABLE,
      },
      "each kind counted": {
        _tag: "Found",
        papers: exact(40),
        matches: exact(241),
      },
      "words and a citation": {
        _tag: "Found",
        papers: exact(40),
        matches: exact(241),
      },
      "a full window": {
        _tag: "Found",
        papers: orMore(40),
        matches: orMore(241),
      },
      "a full window for a short word": {
        _tag: "Found",
        papers: orMore(40),
        matches: orMore(241),
      },
      "a part": { _tag: "Part", papers: exact(40) },
      "papers while an index builds": { _tag: "Building" },
      "each paper while an index updates": {
        _tag: "Found",
        papers: exact(1),
        matches: null,
      },
      "conditions only": { _tag: "Found", papers: orMore(1), matches: null },
    });
  });
});

describe("kindCounts", () => {
  it("gives a number only to a kind that the engine counted, and none to 0 or more", () => {
    const row = (
      unitsRead: SearchIndexCoverage,
      found: NonNullable<QuerySearch["found"]>,
    ) =>
      kindCounts(
        shown({ search: searchOf([items(), unitsRead], found) }),
        false,
      ).map(({ count, atLeast }) => [count, atLeast]);
    expect({
      whole: row(units(), { annotation: exact(16), abstract: exact(0) }),
      "a full window": row(CUT, {
        annotation: orMore(40),
        abstract: orMore(0),
      }),
      "not counted": row(units(UPDATING), { item: exact(2) }),
    }).toEqual({
      whole: [
        [16, false],
        [0, false],
      ],
      "a full window": [
        [40, true],
        [null, false],
      ],
      "not counted": [
        [null, false],
        [null, false],
      ],
    });
  });
});

describe("moreHits", () => {
  it("offers the matches that a paper does not list yet, one read at a time", () => {
    expect({
      "more than one read": moreHits(paper({ matchCount: 44 }), true),
      "the last read": moreHits(paper({ matchCount: 8 }), true),
      "each match listed": moreHits(paper({ matchCount: 3 }), false),
      "no more to read": moreHits(
        paper({ matchCount: 44, exhausted: true }),
        false,
      ),
    }).toEqual({
      "more than one read": { show: 20, left: orMore(41) },
      "the last read": { show: 5, left: null },
      "each match listed": null,
      "no more to read": null,
    });
  });
});
