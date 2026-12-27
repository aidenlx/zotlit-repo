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
  sentences,
}: {
  text: string;
  rest?: string;
  end?: number;
  matches: readonly string[];
  sentences: readonly string[];
}) =>
  rowMatch(HIT, {
    pageLabel: null,
    fields: [{ field: "page", text, ranges: placesInOrder(text, matches) }],
    page: {
      quality: "read",
      md5: MD5,
      end,
      sentences: placesInOrder(text + rest, sentences),
      rest,
      leftOut: [],
    },
  }).anchor!;

const LONG = `the river, ${"a hill, ".repeat(100)}the lake.`;

describe("the anchor of a page hit", () => {
  it.for([
    {
      what: "the whole sentence of a match in its middle",
      page: {
        text: "Hills rest. One river and one lake dry. Ice melts.",
        matches: ["river", "lake"],
        sentences: ["One river and one lake dry."],
      },
      anchor: {
        exact: "One river and one lake dry.",
        prefix: "Hills rest. ",
        suffix: " Ice melts.",
        terms: ["river", "lake"],
        hint: { kind: "pdf", pageIndex: 3, at: 10 / 41, md5: MD5 },
      },
    },
    {
      what: "all text from the sentence of the first match to that of the last one",
      page: {
        text: "Ice melts. A river dries. Hills rest. A lake dries. Ice melts.",
        matches: ["river", "lake"],
        sentences: ["A river dries.", "A lake dries."],
      },
      anchor: { exact: "A river dries. Hills rest. A lake dries." },
    },
    {
      what: "a sentence over the page end, with the text that the search does not mark",
      page: {
        text: "Hills rest. One river\nand one",
        end: 21,
        rest: " lake dry. Ice melts.\n",
        matches: ["river"],
        sentences: ["One river\nand one lake dry."],
      },
      anchor: {
        exact: "One river\nand one lake dry.",
        prefix: "Hills rest. ",
        suffix: " Ice melts.",
        terms: ["river"],
        hint: {
          kind: "pdf",
          pageIndex: 3,
          endPageIndex: 4,
          at: 10 / 18,
          md5: MD5,
        },
      },
    },
    {
      what: "a word over the page end as one term",
      page: {
        text: "We have demon\u{ad}strated it.",
        end: 13,
        matches: ["demon\u{ad}strated"],
        sentences: ["We have demon\u{ad}strated it."],
      },
      anchor: {
        exact: "We have demon\u{ad}strated it.",
        terms: ["demon\u{ad}strated"],
        hint: { pageIndex: 3, endPageIndex: 4 },
      },
    },
    {
      what: "from the start of the next page for a match after the page break",
      page: {
        text: "One river\nand one lake. Ice",
        end: 9,
        rest: " melts.\n",
        matches: ["lake"],
        sentences: ["One river\nand one lake."],
      },
      anchor: {
        exact: "and one lake.",
        prefix: "",
        terms: ["lake"],
        hint: { kind: "pdf", pageIndex: 4, md5: MD5 },
      },
    },
    {
      what: "only the matches of a very long sentence",
      page: {
        text: `See ${LONG}`,
        matches: ["river, a hill"],
        sentences: [`See ${LONG}`],
      },
      anchor: {
        exact: "river, a hill",
        prefix: "See the ",
        terms: ["river, a hill"],
      },
    },
    {
      what: "a match of a very long sentence only to the page end",
      page: {
        text: "The river\nand",
        end: 9,
        rest: LONG,
        matches: ["river\nand"],
        sentences: [`The river\nand${LONG}`],
      },
      anchor: { exact: "river", prefix: "The ", suffix: "" },
    },
    {
      what: "no words for a page with no match",
      page: { text: "One river", matches: [], sentences: [] },
      anchor: { exact: "", terms: [], hint: { pageIndex: 3 } },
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
        sentences: [
          [
            PAGE.lastIndexOf(SENTENCE),
            PAGE.lastIndexOf(SENTENCE) + SENTENCE.length,
          ],
        ],
        rest: "",
        leftOut: [],
      },
    });
    expect(match.snippet).toMatch(/^….*…$/su);
    expect(match.anchor).toMatchObject({ exact: SENTENCE });
    const { prefix, suffix, hint } = match.anchor!;
    expect(PAGE).toContain(`${prefix}${SENTENCE}${suffix}`);
    expect([prefix, suffix].join("")).not.toContain("…");
    expect(hint.at).toBeCloseTo(0.57, 1);
  });
});
