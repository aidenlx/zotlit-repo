import type {
  Ask,
  Hit,
  SearchViewState,
  Shown,
} from "#core/search-view/model.ts";
import * as Atom from "effect/reactivity/Atom";
import { expect, it } from "vitest";

import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";

import { countAnsweredPapers } from "./count-papers.ts";

import { askOf, EMPTY } from "#core/search-view/model.ts";

const answered = (
  ask: Ask,
  keys: readonly string[],
  hits: readonly Hit[] = [],
): SearchViewState => {
  const shown: Shown = {
    ask,
    papers: keys.map((key) => ({
      key,
      title: { text: key, ranges: [] },
      meta: { creators: null, year: null },
      pdf: true,
      matchCount: 0,
      hits,
      listed: 0,
      exhausted: true,
    })),
    search: null,
    matched: keys.length,
    matchedAtLeast: false,
    more: false,
  };
  return { _tag: "Answered", ask, shown };
};

it("counts the papers of each answer and of each longer list, and none for more matches of a paper or a search in progress", () => {
  const registry = makeAtomRegistry();
  const search = Atom.make<SearchViewState>(EMPTY);
  const asked: (readonly string[] | "cleared")[] = [];
  const stop = countAnsweredPapers(registry, search, {
    count: (papers) => asked.push(papers),
    clear: () => asked.push("cleared"),
  });
  const memory = askOf({ typed: "memory", kinds: [], sort: "relevance" });
  const match: Hit = {
    kind: "match",
    key: "A",
    text: { text: "memory", ranges: [] },
  };
  for (const state of [
    answered(memory, ["A"]),
    answered(memory, ["A"], [match]),
    answered(memory, ["A", "B"]),
    { _tag: "Asking", ask: memory, shown: null },
    answered(memory, ["A", "B"]),
    EMPTY,
  ] satisfies SearchViewState[])
    registry.set(search, state);
  stop();
  registry.dispose();
  expect(asked).toEqual([["A"], ["A", "B"], ["A", "B"], "cleared"]);
});
