import { describe, expect, it } from "vitest";

import { foldedKey } from "@zotlit/shared/text-norm";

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
  end = text.length,
  sentences = [text],
  matches,
  nearby = text,
}: {
  text: string;
  end?: number;
  sentences?: readonly string[];
  matches: readonly string[];
  nearby?: string;
}) =>
  rowMatch(HIT, {
    pageLabel: null,
    fields: [{ field: "page", text, ranges: placesInOrder(text, matches) }],
    page: {
      quality: "read",
      md5: MD5,
      end,
      sentences: placesInOrder(text, sentences),
      rest: "",
      leftOut: [],
      nearbyKey: foldedKey(nearby),
    },
  }).anchor!;

describe("the anchor of a page hit", () => {
  it.for([
    {
      what: "the text from the first match to the last one, with the rest of a short sentence",
      page: {
        text: "Hills rest. One river and one lake dry. Ice melts.",
        sentences: ["One river and one lake dry."],
        matches: ["river", "lake"],
      },
      anchor: {
        exact: "One river and one lake dry.",
        prefix: "Hills rest. ",
        suffix: " Ice melts.",
        hint: { kind: "pdf", pageIndex: 3, at: 10 / 41, md5: MD5 },
      },
    },
    {
      what: "one word with only enough words on its two sides",
      page: {
        text: "In spring a few of the rivers that carry sand and stones to the sea run high.",
        matches: ["sand"],
      },
      anchor: { exact: "rivers that carry sand and stones" },
    },
    {
      what: "fewer characters of Chinese, because each is long in a link",
      page: {
        text: "在每年春天的时候许多河流会把大量泥沙带到遥远的海边然后慢慢地留在那里。",
        matches: ["泥沙"],
      },
      anchor: { exact: "多河流会把大量泥沙带到遥远的海边" },
    },
    {
      what: "enough words on each side of a page end, also of another sentence",
      page: {
        text: "All of the hills lose their soil to the wind. We have demon\u{ad}strated it. Marsh and Lee tell that the delta grows with each flood.",
        end: 59,
        sentences: ["We have demon\u{ad}strated it."],
        matches: ["demon\u{ad}strated"],
      },
      anchor: {
        exact:
          "their soil to the wind. We have demonstrated it. Marsh and Lee tell that",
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
        exact: "and one lake. Ice",
        prefix: "",
        suffix: "",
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
        sentences: [],
        rest: "",
        leftOut: [],
        nearbyKey: "",
      },
    });
    expect(match.snippet).toMatch(/^….*…$/su);
    expect(match.anchor).toMatchObject({ exact: "carry sand" });
    const { prefix, suffix, hint } = match.anchor!;
    expect(PAGE.replaceAll("\n", " ")).toContain(
      `${prefix}carry sand${suffix}`,
    );
    expect([prefix, suffix].join("")).not.toContain("…");
    expect(hint.at).toBeCloseTo(0.57, 1);
  });

  const LICENCE =
    "This is an open access article under the terms of the licence. Rivers carry sand to the sea in each environment of the world, and the hills lose their soil to the wind.";
  const contextOf = (nearby: string) => {
    const { prefix, exact, suffix } = anchorOf({
      text: LICENCE,
      sentences: [],
      matches: ["Rivers carry sand to the sea in each environment"],
      nearby,
    });
    expect(LICENCE).toContain(prefix + exact + suffix);
    return [prefix, suffix].map((side) => side.replaceAll(/\s/gu, "").length);
  };

  it("has more context, until the text around the match is one time in the pages nearby", () => {
    expect(contextOf(LICENCE)).toEqual([32, 32]);
    expect(
      contextOf(`${LICENCE} ${LICENCE.replace("open access", "early")}`),
    ).toEqual([48, 45]);
  });

  it("has the usual context when more does not help", () => {
    expect(contextOf(`${LICENCE} ${LICENCE}`)).toEqual([32, 32]);
  });
});
