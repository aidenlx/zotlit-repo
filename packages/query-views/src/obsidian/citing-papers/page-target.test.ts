import { expect, it } from "vitest";

import { subpathOf } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { parseAnchorSubpath } from "@zotlit/shared/anchor-link";

import { citationTarget, pageTarget } from "./page-target.ts";

const IN_PDF = { attachmentKey: "PDF", pageIndex: 3, pageLabel: "12" };

it("links a search hit to its words on its page, with each word as a term", () => {
  const text = "Rivers keep slow records\nof rain and of snow.";
  const linkOf = (ranges: [number, number][]) =>
    parseAnchorSubpath(
      subpathOf(pageTarget({ ...IN_PDF, text: { text, ranges } })),
    );
  expect(
    linkOf([
      [12, 16],
      [17, 24],
    ]),
  ).toEqual({
    exact: "slow records",
    prefix: "Rivers keep ",
    suffix: "",
    terms: ["slow", "records"],
    hint: { kind: "pdf", pageIndex: 3, at: 0.4762 },
  });
  expect(linkOf([[28, 32]])).toEqual({
    exact: "rain",
    prefix: "of ",
    suffix: " and of snow.",
    terms: ["rain"],
    hint: { kind: "pdf", pageIndex: 4 },
  });
});

it("links to the part of the sentence on its page, and in the reference list to the words that name the paper", () => {
  const sentence = "Rivers keep slow records (Marsh, 2014) of rain.";
  const inSentence = citationTarget({
    _tag: "Mention",
    ...IN_PDF,
    text: { text: sentence, ranges: [[26, 37]] },
    onPage: [12, sentence.length],
    count: 2,
  });
  expect(inSentence).toEqual({
    kind: "page",
    attachmentKey: "PDF",
    anchor: {
      exact: "slow records (Marsh, 2014) of rain.",
      prefix: "Rivers keep ",
      suffix: "",
      hint: { kind: "pdf", pageIndex: 3 },
    },
  });
  const inList = citationTarget({
    _tag: "Reference",
    ...IN_PDF,
    text: { text: "Marsh A. Rivers as archives. 2014.", ranges: [[9, 27]] },
  });
  expect(inList).toMatchObject({ anchor: { exact: "Rivers as archives" } });
});
