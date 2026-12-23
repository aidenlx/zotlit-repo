import { expect, it } from "vitest";

import { pageQuote } from "./hits.ts";

it.for([
  {
    what: "from the first match to the last one",
    text: "One river and one lake.",
    ranges: [
      [4, 9],
      [18, 22],
    ],
    quote: { quote: "river and one lake", before: "One " },
  },
  {
    what: "only on the page of the first match",
    text: "One river\nand one lake.",
    ranges: [
      [4, 9],
      [18, 22],
    ],
    quote: { quote: "river", before: "One " },
  },
  {
    what: "to the page end for a match over it",
    text: "One river\nand one lake.",
    ranges: [[4, 13]],
    quote: { quote: "river", before: "One " },
  },
  {
    what: "to the page end for a match of a word over it",
    text: "We have demon\u{ad}strated it.",
    ranges: [[8, 21]],
    quote: { quote: "demon", before: "We have " },
  },
  {
    what: "with no words for a page with no match",
    text: "One river",
    ranges: [],
    quote: { quote: "", before: "" },
  },
] as const)("quotes a page hit $what", ({ text, ranges, quote }) => {
  expect(pageQuote({ text, ranges })).toEqual(quote);
});
