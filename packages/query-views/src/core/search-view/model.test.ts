import { describe, expect, it } from "vitest";

import type { Ask, Paper, SearchViewState, Shown } from "./model.ts";
import { askAgain, askOf, EMPTY, searchViewStep } from "./model.ts";

import { diagnostic } from "#worker/item-query/contract.ts";

const ask = (typed: string) => askOf({ typed, kinds: [], sort: "relevance" });

const shownFor = (asked: Ask): Shown => ({
  ask: asked,
  papers: [],
  search: null,
  terms: [],
  matched: 0,
  matchedAtLeast: false,
  more: false,
});

const FAULT = diagnostic("source-unavailable");

function answered(text: string): SearchViewState {
  const asked = ask(text);
  return searchViewStep(searchViewStep(EMPTY, { _tag: "Asked", ask: asked }), {
    _tag: "Answered",
    shown: shownFor(asked),
  });
}

describe("searchViewStep", () => {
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

  it("reads a failed answer of a text that the reader refuses as a fault of the text", () => {
    const typed = ask("memory -(exact excerpt)");
    const asking = searchViewStep(answered("memory"), {
      _tag: "Asked",
      ask: typed,
    });
    expect(
      searchViewStep(asking, { _tag: "Failed", ask: typed, fault: FAULT }),
    ).toMatchObject({
      _tag: "Faulted",
      ask: typed,
      fault: { text: typed.typed, problem: { problem: "form" } },
      shown: { ask: { typed: "memory" } },
    });
  });

  it("keeps under the first rows what only the last whole answer has, when one text continues the other", () => {
    const paper = (key: string, ...hits: readonly string[]): Paper => ({
      key,
      title: { text: key, ranges: [] },
      meta: { creators: null, year: null },
      pdf: false,
      matchCount: hits.length,
      hits: hits.map((hit) => ({
        kind: "match",
        key: hit,
        text: { text: hit, ranges: [] },
      })),
      listed: hits.length,
      exhausted: true,
    });
    const rows = (typed: string) => {
      const before = { ...shownFor(ask("plast")) };
      const whole: SearchViewState = {
        _tag: "Answered",
        ask: before.ask,
        shown: {
          ...before,
          papers: [paper("A", "a1", "a2"), paper("B"), paper("INSIDE", "i1")],
        },
      };
      const next = ask(typed);
      const state = searchViewStep(
        searchViewStep(whole, { _tag: "Asked", ask: next }),
        {
          _tag: "Previewed",
          shown: { ...shownFor(next), papers: [paper("B"), paper("A", "a2")] },
        },
      );
      return state._tag === "Asking"
        ? state.shown?.papers.map(
            ({ key, hits }) => `${key} ${hits.map((hit) => hit.key).join(" ")}`,
          )
        : null;
    };
    expect({
      longer: rows("plasti"),
      shorter: rows("plas"),
      other: rows("memory"),
    }).toEqual({
      longer: ["B ", "A a2 a1", "INSIDE i1"],
      shorter: ["B ", "A a2 a1", "INSIDE i1"],
      other: ["B ", "A a2"],
    });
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
