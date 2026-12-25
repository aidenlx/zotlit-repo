import { describe, expect, it } from "vitest";

import type { SearchHit } from "./index.ts";
import { rowMatch } from "./search-matches.ts";

const MD5 = "a".repeat(32);

const HIT: SearchHit = {
  kind: "page",
  key: "PDF22222",
  libraryID: 1,
  itemID: 2,
  attachmentID: 2,
  parentItemID: 1,
  pageIndex: 3,
};

const anchorOf = (
  text: string,
  {
    ranges,
    end = text.length,
  }: { ranges: readonly (readonly [number, number])[]; end?: number },
) =>
  rowMatch(HIT, {
    pageLabel: null,
    fields: [{ field: "page", text, ranges }],
    page: { md5: MD5, end },
  }).anchor!;

describe("the anchor of a page hit", () => {
  it.for([
    {
      what: "from the first match to the last one",
      text: "One river and one lake.",
      ranges: [
        [4, 9],
        [18, 22],
      ],
      anchor: {
        exact: "river and one lake",
        prefix: "One ",
        suffix: ".",
        terms: ["river", "lake"],
        hint: { pageIndex: 3, at: 3 / 19, md5: MD5 },
      },
    },
    {
      what: "only on the page of the first match",
      text: "One river\nand one lake.",
      end: 9,
      ranges: [
        [4, 9],
        [18, 22],
      ],
      anchor: { exact: "river", prefix: "One ", suffix: "", terms: ["river"] },
    },
    {
      what: "to the page end for a match of a word over it",
      text: "We have demon\u{ad}strated it.",
      end: 13,
      ranges: [[8, 21]],
      anchor: { exact: "demon", prefix: "We have ", suffix: "" },
    },
    {
      what: "on the next page for a match after the page break",
      text: "One river\nand one lake, one lake.",
      end: 9,
      ranges: [
        [18, 22],
        [28, 32],
      ],
      anchor: {
        exact: "lake, one lake",
        prefix: "and one ",
        suffix: ".",
        terms: ["lake"],
        hint: { kind: "pdf", pageIndex: 4, md5: MD5 },
      },
    },
    {
      what: "over a line break and a soft hyphen that are not the page end",
      text: "One river\nand one la\u{ad}ke.",
      ranges: [
        [4, 9],
        [18, 23],
      ],
      anchor: { exact: "river\nand one la\u{ad}ke", suffix: "." },
    },
    {
      what: "with no words for a page with no match",
      text: "One river",
      ranges: [],
      anchor: { exact: "", terms: [], hint: { pageIndex: 3 } },
    },
  ] as const)("quotes $what", ({ text, ranges, anchor, ...page }) => {
    expect(anchorOf(text, { ranges, ...page })).toMatchObject(anchor);
  });

  const SENTENCE = "Rivers carry sand to the sea in each environment.";
  const line = (at: number) => `The hills lose their soil number ${at}.`;
  const LINES = [
    SENTENCE,
    ...Array.from({ length: 8 }, (_, at) => line(at)),
    SENTENCE,
    ...Array.from({ length: 6 }, (_, at) => line(at + 8)),
  ];
  const PAGE = LINES.join("\n");
  const linked = PAGE.lastIndexOf("carry sand");

  it("has the context of the page, not of the cut snippet", () => {
    const match = rowMatch(HIT, {
      pageLabel: null,
      fields: [{ field: "page", text: PAGE, ranges: [[linked, linked + 10]] }],
      page: { md5: MD5, end: PAGE.length },
    });
    expect(match.snippet).toMatch(/^….*…$/su);
    expect(match.anchor).toMatchObject({ exact: "carry sand" });
    const { prefix, suffix, hint } = match.anchor!;
    expect(PAGE).toContain(`${prefix}carry sand${suffix}`);
    expect([prefix, suffix].join("")).not.toContain("…");
    expect(hint.at).toBeCloseTo(0.57, 1);
  });
});
