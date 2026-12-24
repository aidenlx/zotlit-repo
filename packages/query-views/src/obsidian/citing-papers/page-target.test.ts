import { expect, it } from "vitest";

import { citationTarget } from "./page-target.ts";

const IN_PDF = { attachmentKey: "PDF", pageIndex: 3, pageLabel: "12" };

it("quotes the part of the sentence on its page, and in the reference list the words that name the paper", () => {
  const sentence = "Rivers keep slow records (Marsh, 2014) of rain.";
  const inSentence = citationTarget({
    _tag: "Mention",
    ...IN_PDF,
    text: { text: sentence, ranges: [[26, 37]] },
    onPage: [12, sentence.length],
    count: 2,
  });
  expect(inSentence).toMatchObject({
    kind: "page",
    pageIndex: 3,
    quote: "slow records (Marsh, 2014) of rain.",
  });
  const inList = citationTarget({
    _tag: "Reference",
    ...IN_PDF,
    text: { text: "Marsh A. Rivers as archives. 2014.", ranges: [[9, 27]] },
  });
  expect(inList).toMatchObject({ quote: "Rivers as archives" });
});
