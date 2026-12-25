import { expect, it } from "vitest";

import { pagePassage } from "./hits.ts";

it.for([
  {
    what: "from the first match to the last one",
    text: "One river and one lake.",
    ranges: [
      [4, 9],
      [18, 22],
    ],
    passage: {
      quote: { exact: "river and one lake", prefix: "One ", suffix: "." },
      terms: ["river", "lake"],
      pagesAfter: 0,
      at: 3 / 19,
    },
  },
  {
    what: "only on the page of the first match",
    text: "One river\nand one lake.",
    ranges: [
      [4, 9],
      [18, 22],
    ],
    passage: {
      quote: { exact: "river", prefix: "One ", suffix: "" },
      terms: ["river"],
    },
  },
  {
    what: "to the page end for a match of a word over it",
    text: "We have demon\u{ad}strated it.",
    ranges: [[8, 21]],
    passage: {
      quote: { exact: "demon", prefix: "We have ", suffix: "" },
      terms: ["demon"],
    },
  },
  {
    what: "on the next page for a match after the page break",
    text: "One river\nand one lake, one lake.",
    ranges: [
      [18, 22],
      [28, 32],
    ],
    passage: {
      quote: { exact: "lake, one lake", prefix: "and one ", suffix: "." },
      terms: ["lake"],
      pagesAfter: 1,
    },
  },
  {
    what: "with no words for a page with no match",
    text: "One river",
    ranges: [],
    passage: { quote: { exact: "" }, terms: [] },
  },
] as const)("quotes a page hit $what", ({ text, ranges, passage }) => {
  expect(pagePassage({ text, ranges })).toMatchObject(passage);
});
