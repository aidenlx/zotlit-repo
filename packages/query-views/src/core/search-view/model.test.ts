import type { Diagnostic } from "#worker/item-query/contract.ts";
import { describe, expect, it } from "vitest";

import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";

import type { Ask, Paper, SearchViewState, Shown } from "./model.ts";
import { askAgain, EMPTY, searchViewStep, shownOf } from "./model.ts";
import { kindCounts, liveText } from "./presentation.ts";

import { diagnostic } from "#worker/item-query/contract.ts";

const ask = (text: string): Ask => ({ text, kinds: [], sort: "relevance" });

const shownFor = (asked: Ask): Shown => ({
  ask: asked,
  papers: [],
  search: null,
  matched: 0,
  more: false,
});

const FAULT = diagnostic("source-unavailable", "The database is busy.");

function answered(text: string): SearchViewState {
  const asked = ask(text);
  return searchViewStep(searchViewStep(EMPTY, { _tag: "Asked", ask: asked }), {
    _tag: "Answered",
    shown: shownFor(asked),
  });
}

describe("searchViewStep", () => {
  it("keeps the rows of the last answer while a new text is asked", () => {
    const before = answered("memory");
    const next = searchViewStep(before, {
      _tag: "Asked",
      ask: ask("memory a"),
    });
    expect(next).toMatchObject({
      _tag: "Asking",
      shown: before._tag === "Answered" && before.shown,
    });
  });

  it("clears the rows when the text is blank", () => {
    expect(
      searchViewStep(answered("memory"), { _tag: "Asked", ask: ask("  ") }),
    ).toBe(EMPTY);
  });

  it("drops an answer that a later key made old", () => {
    const first = ask("mem");
    const asking = searchViewStep(
      searchViewStep(EMPTY, { _tag: "Asked", ask: first }),
      { _tag: "Asked", ask: ask("memo") },
    );
    expect(
      searchViewStep(asking, { _tag: "Answered", shown: shownFor(first) }),
    ).toBe(asking);
    expect(
      searchViewStep(asking, { _tag: "Failed", ask: first, fault: FAULT }),
    ).toBe(asking);
  });

  it("keeps the rows of the last answer when the answer fails, and after the next key", () => {
    const before = answered("memory");
    const shown = before._tag === "Answered" ? before.shown : null;
    const typed = ask("memory OR");
    const faulted = searchViewStep(
      searchViewStep(before, { _tag: "Asked", ask: typed }),
      {
        _tag: "Failed",
        ask: typed,
        fault: FAULT,
      },
    );
    expect(faulted).toEqual({
      _tag: "Unread",
      ask: typed,
      code: "source-unavailable",
      shown,
    });
    expect(
      searchViewStep(faulted, { _tag: "Asked", ask: ask("memory OR a") }),
    ).toMatchObject({
      _tag: "Asking",
      shown,
    });
  });

  it("reads a failed answer of a text that the reader refuses as a fault of the text, and keeps no sentence of the engine", () => {
    const typed = ask("memory -(exact excerpt)");
    const asking = searchViewStep(answered("memory"), {
      _tag: "Asked",
      ask: typed,
    });
    const failed = (fault: Diagnostic) =>
      searchViewStep(asking, { _tag: "Failed", ask: typed, fault });
    const expected = {
      _tag: "Faulted",
      ask: typed,
      fault: {
        text: typed.text,
        problem: {
          problem: "form",
          part: {
            kind: "excluded-parentheses",
            text: "-(exact excerpt)",
            from: 7,
            to: 23,
          },
        },
      },
    };
    expect(failed(diagnostic("invalid-argument", "A sentence."))).toMatchObject(
      expected,
    );
    expect(failed(FAULT)).toMatchObject(expected);
  });

  it("extends only the rows that the extension was read for", () => {
    const before = answered("memory");
    const shown =
      before._tag === "Answered" ? before.shown : shownFor(ask("x"));
    const to = { ...shown, more: true };
    expect(
      searchViewStep(before, { _tag: "Extended", from: shown, to }),
    ).toMatchObject({ shown: to });
    expect(
      searchViewStep(before, { _tag: "Extended", from: { ...shown }, to }),
    ).toBe(before);
  });

  it("asks the same text again so that the answer of the run before is dropped", () => {
    const before = answered("memory");
    const again = askAgain(before)!;
    expect(again).toEqual(before._tag === "Answered" && before.ask);
    const asking = searchViewStep(before, { _tag: "Asked", ask: again });
    expect(
      searchViewStep(asking, {
        _tag: "Answered",
        shown: shownFor(before._tag === "Answered" ? before.ask : again),
      }),
    ).toBe(asking);
    expect(askAgain(EMPTY)).toBeNull();
  });
});

describe("the counts of the kind row while an index updates", () => {
  const exact = (count: number) => ({ count, atLeast: false });
  const items: SearchIndexCoverage = {
    index: "items",
    state: { _tag: "Ready", updating: false },
    cut: false,
  };
  const units = (state: SearchIndexCoverage["state"]): SearchIndexCoverage => ({
    index: "units",
    state,
    cut: false,
  });
  const READY = units({ _tag: "Ready", updating: false });
  const UPDATING = units({ _tag: "Ready", updating: true });
  const paper: Paper = {
    key: "P",
    title: { text: "T", ranges: [] },
    meta: { creators: null, year: null },
    pdf: false,
    matchCount: 4,
    hits: [],
    listed: 3,
    exhausted: false,
  };
  const searchOf = (
    indexes: readonly SearchIndexCoverage[],
    found: QuerySearch["found"],
  ): QuerySearch => ({
    terms: [],
    conditions: [],
    filter: null,
    rest: null,
    hints: [],
    indexes,
    found,
  });
  const shownWith = (asked: Ask, search: QuerySearch): Shown => ({
    ask: asked,
    papers: [paper],
    search,
    matched: 1,
    more: false,
  });
  const answer = (state: SearchViewState, shown: Shown) =>
    searchViewStep(searchViewStep(state, { _tag: "Asked", ask: shown.ask }), {
      _tag: "Answered",
      shown,
    });
  const memory = ask("memory");
  const counted = answer(
    EMPTY,
    shownWith(
      memory,
      searchOf([items, READY], {
        item: exact(1),
        annotation: exact(16),
        abstract: exact(3),
      }),
    ),
  );
  const updatingFor = (asked: Ask) =>
    shownWith(asked, searchOf([items, UPDATING], { item: exact(1) }));
  const rowOf = (state: SearchViewState) => kindCounts(shownOf(state));
  const SHOWN = [
    { kind: "annotation", count: 16, atLeast: false },
    { kind: "abstract", count: 3, atLeast: false },
  ];
  const NO_NUMBERS = [
    { kind: "annotation", count: null, atLeast: false },
    { kind: "abstract", count: null, atLeast: false },
  ];

  it("keeps the numbers that the row showed last for the same text, kinds and sort, and speaks no new count", () => {
    const updating = answer(counted, updatingFor(memory));
    expect(rowOf(updating)).toEqual(SHOWN);
    expect(liveText(updating)).toBe(liveText(counted));
    const again = answer(updating, updatingFor({ ...memory }));
    expect(rowOf(again)).toEqual(SHOWN);
    const updated = answer(
      again,
      shownWith(
        memory,
        searchOf([items, READY], {
          item: exact(1),
          annotation: exact(17),
          abstract: exact(3),
        }),
      ),
    );
    expect(rowOf(updated)).toEqual([
      { kind: "annotation", count: 17, atLeast: false },
      { kind: "abstract", count: 3, atLeast: false },
    ]);
  });

  it("keeps the numbers when Show more reads the next page of papers while the index updates", () => {
    const from = shownOf(counted)!;
    const extended = searchViewStep(counted, {
      _tag: "Extended",
      from,
      to: { ...updatingFor(memory), papers: [paper, { ...paper, key: "Q" }] },
    });
    expect(rowOf(extended)).toEqual(SHOWN);
  });

  it("drops the numbers on a new text, a new kind or a new sort", () => {
    for (const asked of [
      ask("memory a"),
      { ...memory, kinds: ["annotation"] },
      { ...memory, sort: "year" },
    ] satisfies Ask[])
      expect(rowOf(answer(counted, updatingFor(asked)))).toEqual(NO_NUMBERS);
  });

  it("drops the numbers when the library that the view reads changes, also for the same text", () => {
    const switched = searchViewStep(counted, { _tag: "SourceChanged" });
    expect(rowOf(switched)).toEqual(NO_NUMBERS);
    expect(rowOf(answer(switched, updatingFor(memory)))).toEqual(NO_NUMBERS);
    const kept = answer(counted, updatingFor(memory));
    expect(
      rowOf(
        answer(
          searchViewStep(kept, { _tag: "SourceChanged" }),
          updatingFor(memory),
        ),
      ),
    ).toEqual(NO_NUMBERS);
  });

  it("keeps no number for a kind that the engine leaves out for a reason other than an update", () => {
    const unavailable = answer(
      counted,
      shownWith(
        memory,
        searchOf([items, units({ _tag: "Unavailable", reason: "index" })], {
          item: exact(1),
        }),
      ),
    );
    expect(rowOf(unavailable)).toEqual(NO_NUMBERS);
  });
});
