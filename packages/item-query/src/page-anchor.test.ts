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

function placesInOrder(
  text: string,
  parts: readonly string[],
): [number, number][] {
  let at = 0;
  return parts.map((part) => {
    const start = text.indexOf(part, at);
    at = start + part.length;
    return [start, at];
  });
}

const anchorOf = ({
  text,
  rest = "",
  end = text.length,
  matches,
}: {
  text: string;
  rest?: string;
  end?: number;
  matches: readonly string[];
}) =>
  rowMatch(HIT, {
    pageLabel: null,
    fields: [{ field: "page", text, ranges: placesInOrder(text, matches) }],
    page: {
      quality: "read",
      md5: MD5,
      end,
      rest,
      leftOut: [],
    },
  }).anchor!;

describe("the anchor of a page hit", () => {
  it.for([
    {
      what: "the text from the first match to the last one",
      page: {
        text: "Hills rest. One river and one lake dry. Ice melts.",
        matches: ["river", "lake"],
      },
      anchor: {
        exact: "river and one lake",
        prefix: "Hills rest. One ",
        suffix: " dry. Ice melts.",
        hint: { kind: "pdf", pageIndex: 3, at: 13 / 41, md5: MD5 },
      },
    },
    {
      what: "a match over the page end, with the text of the next page after it",
      page: {
        text: "One river\nand one",
        end: 9,
        rest: " lake dry.\n",
        matches: ["river\nand"],
      },
      anchor: {
        exact: "river\nand",
        prefix: "One ",
        suffix: " one lake dry.",
        hint: {
          kind: "pdf",
          pageIndex: 3,
          endPageIndex: 4,
          at: 3 / 8,
          md5: MD5,
        },
      },
    },
    {
      what: "a word that the page end divides",
      page: {
        text: "We have demon\u{ad}strated it.",
        end: 13,
        matches: ["demon\u{ad}strated"],
      },
      anchor: {
        exact: "demon\u{ad}strated",
        hint: { pageIndex: 3, endPageIndex: 4 },
      },
    },
    {
      what: "a match after the page break as text of the next page",
      page: {
        text: "One river\nand one lake. Ice",
        end: 9,
        matches: ["lake"],
      },
      anchor: {
        exact: "lake",
        prefix: "and one ",
        suffix: ". Ice",
        hint: { kind: "pdf", pageIndex: 4, md5: MD5 },
      },
    },
    {
      what: "no words for a page with no match",
      page: { text: "One river", matches: [] },
      anchor: { exact: "", hint: { pageIndex: 3 } },
    },
  ])("quotes $what", ({ page, anchor }) => {
    expect(anchorOf(page)).toMatchObject(anchor);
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
      page: {
        quality: "read",
        md5: MD5,
        end: PAGE.length,
        rest: "",
        leftOut: [],
      },
    });
    expect(match.snippet).toMatch(/^….*…$/su);
    expect(match.anchor).toMatchObject({ exact: "carry sand" });
    const { prefix, suffix, hint } = match.anchor!;
    expect(PAGE).toContain(`${prefix}carry sand${suffix}`);
    expect([prefix, suffix].join("")).not.toContain("…");
    expect(hint.at).toBeCloseTo(0.57, 1);
  });
});
