import { describe, expect, it } from "vitest";

import type { Ask, SearchViewState, Shown } from "./model.ts";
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
  pdfPages: "none",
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
