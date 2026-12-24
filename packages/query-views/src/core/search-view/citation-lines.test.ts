import { expect, it } from "vitest";

import type { CitationTerm } from "@zotlit/item-query";
import type { CitationPlace } from "@zotlit/zotero-reads/contract/rpc.ts";

import { citationLines, pairsOf } from "./citation-lines.ts";
import type { Paper, Shown } from "./model.ts";

import { mentionIn } from "#__fixtures__/citing-papers.ts";

const RIVERS: CitationTerm = {
  key: "cites",
  papers: ["RIVERS", "RIVERSg7"],
  name: "Rivers",
};
const LAKES: CitationTerm = {
  key: "citedby",
  papers: ["LAKES"],
  name: "Lakes",
};
const PAPER = { key: "PAPER" } as Paper;

it("asks for the place in the paper for cites, and in the other paper for citedby", () => {
  const pairs = pairsOf({ terms: [[RIVERS], [LAKES]], papers: [PAPER] });
  expect([...pairs.values()]).toEqual([
    { citing: ["PAPER"], cited: ["RIVERS", "RIVERSg7"] },
    { citing: ["LAKES"], cited: ["PAPER"] },
  ]);
});

const [inPaper, inLakes] = [mentionIn("PAPER"), mentionIn("LAKES")];

it.for<{
  what: string;
  terms: Shown["terms"];
  /** In the order of the terms. */
  places: readonly (CitationPlace | null)[];
  lines: ReturnType<typeof citationLines>;
}>([
  {
    what: "one term, with no name",
    terms: [[RIVERS]],
    places: [inPaper],
    lines: [{ _tag: "Read", term: null, place: inPaper }],
  },
  {
    what: "each of two terms, with its name",
    terms: [[RIVERS], [LAKES]],
    places: [inPaper, inLakes],
    lines: [
      { _tag: "Read", term: RIVERS, place: inPaper },
      { _tag: "Read", term: LAKES, place: inLakes },
    ],
  },
  {
    what: "the terms of an OR that the paper meets",
    terms: [[RIVERS, LAKES]],
    places: [null, inLakes],
    lines: [{ _tag: "Read", term: LAKES, place: inLakes }],
  },
  {
    what: "an OR as one line until its places are read",
    terms: [[RIVERS, LAKES]],
    places: [],
    lines: [{ _tag: "Reading" }],
  },
  { what: "no term", terms: [], places: [], lines: [] },
])("lists under a paper $what", ({ terms, places, lines }) => {
  const ids = [...pairsOf({ terms, papers: [PAPER] }).keys()];
  const read = new Map(places.map((place, at) => [ids[at]!, place]));
  expect(citationLines(terms, PAPER.key, read)).toEqual(lines);
});
