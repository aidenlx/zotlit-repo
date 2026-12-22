import { describe, expect, it } from "vitest";

import { findQuote } from "./quote.ts";

describe("findQuote", () => {
  it.for([
    {
      what: "a quote over a line end with a hyphen",
      items: ["We study inter-", "action of cells"],
      quote: "interaction of",
      range: [0, 9, 1, 9],
    },
    {
      what: "a ligature and an accent",
      items: ["the ﬁrst café"],
      quote: "first cafe",
      range: [0, 4, 0, 13],
    },
    {
      what: "the occurrence with the same words in front",
      items: ["low rate, high rate"],
      quote: "rate",
      before: "a high ",
      range: [0, 15, 0, 19],
    },
    {
      what: "no text that is not on the page",
      items: ["low rate"],
      quote: "high",
      range: null,
    },
    {
      what: "nothing for a quote of signs",
      items: ["a – b"],
      quote: "–",
      range: null,
    },
  ])("finds $what", ({ items, quote, before, range }) => {
    expect(findQuote(items, quote, before)).toEqual(range);
  });
});
