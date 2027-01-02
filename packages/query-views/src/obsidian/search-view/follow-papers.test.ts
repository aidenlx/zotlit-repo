import type {
  Ask,
  Hit,
  SearchViewState,
  Shown,
} from "#core/search-view/model.ts";
import * as Atom from "effect/reactivity/Atom";
import { expect, it } from "vitest";

import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";

import { followPapers } from "./follow-papers.ts";

import { askOf, EMPTY } from "#core/search-view/model.ts";

const shownFor = (
  ask: Ask,
  keys: readonly string[],
  hits: readonly Hit[] = [],
): Shown => ({
  ask,
  papers: keys.map((key) => ({
    key,
    title: { text: key, ranges: [] },
    meta: { creators: null, year: null },
    pdf: true,
    isStandalone: false,
    matchCount: 0,
    matchCountAtLeast: false,
    hits,
    listed: 0,
    exhausted: true,
  })),
  search: null,
  terms: [],
  matched: keys.length,
  matchedAtLeast: false,
  pdfPages: "none",
  more: false,
});

const answered = (...args: Parameters<typeof shownFor>): SearchViewState => ({
  _tag: "Answered",
  ask: args[0],
  shown: shownFor(...args),
});

it("tells the papers of each answer and of each longer list, with none for more matches of a paper or a search in progress", () => {
  const registry = makeAtomRegistry();
  const search = Atom.make<SearchViewState>(EMPTY);
  const told: string[] = [];
  const stop = followPapers(registry, search, {
    listed: ({ papers }, { again }) => {
      const keys = papers.map(({ key }) => key).join(" ");
      told.push(again ? `${keys} again` : keys);
    },
    clear: () => told.push("cleared"),
  });
  const memory = askOf({ typed: "memory", kinds: [], sort: "relevance" });
  const other = askOf({ typed: "attention", kinds: [], sort: "relevance" });
  const match: Hit = {
    kind: "match",
    key: "A",
    text: { text: "memory", ranges: [] },
  };
  for (const state of [
    answered(memory, ["A"]),
    answered(memory, ["A"], [match]),
    answered(memory, ["A", "B"]),
    { _tag: "Asking", ask: memory, shown: shownFor(memory, ["A", "B"]) },
    answered(memory, ["A", "B"]),
    { _tag: "Asking", ask: other, shown: shownFor(memory, ["A", "B"]) },
    {
      _tag: "Asking",
      ask: other,
      shown: shownFor(other, ["C"]),
      previewed: true,
    },
    answered(other, ["C"]),
    EMPTY,
  ] satisfies SearchViewState[])
    registry.set(search, state);
  stop();
  registry.dispose();
  expect(told).toEqual(["A", "A B", "A B again", "C", "cleared"]);
});
