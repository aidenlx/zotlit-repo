import { expect, it } from "vitest";

import type { DurableAnchor, PdfLocator } from "./anchor.ts";
import { wholePage } from "./anchor.ts";
import type { Passage, PassageSource } from "./passage.ts";
import { passageAnchor } from "./passage.ts";

const FILE = { md5: "a".repeat(32), pageIndex: 3 };

const rangeIn = (text: string, part: string): [number, number] => {
  const start = text.indexOf(part);
  return [start, start + part.length];
};

interface Case {
  readonly what: string;
  readonly source: Omit<PassageSource, "md5" | "pageIndex">;
  readonly passage: (text: string) => Passage;
  readonly anchor: Omit<DurableAnchor<PdfLocator>, "hint"> & {
    readonly hint: Omit<PdfLocator, "kind">;
  };
}

const NEXT_PAGE = "Rivers carry sand\nto the sea in spring";

it.for<Case>([
  {
    what: "a text over a page end, on one line and with its end page",
    source: { text: NEXT_PAGE, pageEnd: 17 },
    passage: (text) => ({ all: rangeIn(text, "sand\nto the") }),
    anchor: {
      exact: "sand to the",
      prefix: "Rivers carry ",
      suffix: " sea in spring",
      hint: {
        ...FILE,
        endPageIndex: 4,
        at: expect.closeTo(11 / 15, 1) as number,
      },
    },
  },
  {
    what: "a word that the page end divides, whole",
    source: { text: "We have demon\u{ad}strated it", pageEnd: 13 },
    passage: (text) => ({ all: rangeIn(text, "demon\u{ad}strated") }),
    anchor: {
      exact: "demonstrated",
      prefix: "We have ",
      suffix: " it",
      hint: {
        ...FILE,
        endPageIndex: 4,
        at: expect.closeTo(6 / 11, 1) as number,
      },
    },
  },
  {
    what: "a text after the page end as text of the next page, whose height is not known",
    source: { text: NEXT_PAGE, pageEnd: 17 },
    passage: (text) => ({ all: rangeIn(text, "the sea") }),
    anchor: {
      exact: "the sea",
      prefix: "to ",
      suffix: " in spring",
      hint: { ...FILE, pageIndex: 4 },
    },
  },
  {
    what: "a text before the page end with no text of the next page beside it",
    source: { text: NEXT_PAGE, pageEnd: 17 },
    passage: (text) => ({ all: rangeIn(text, "carry") }),
    anchor: {
      exact: "carry",
      prefix: "Rivers ",
      suffix: " sand",
      hint: { ...FILE, at: expect.closeTo(6 / 15, 1) as number },
    },
  },
  {
    what: "a paragraph with clear first words, by those words only",
    source: {
      text: "Ice melts. The delta grows with each flood of the river.",
    },
    passage: (text) => ({
      startOf: rangeIn(text, "The delta grows with each flood of the river."),
    }),
    anchor: {
      exact: "The delta grows with each flood of",
      prefix: "",
      suffix: "",
      hint: { ...FILE, at: expect.closeTo(9 / 46, 1) as number },
    },
  },
  {
    what: "a paragraph whose first words come two times, with the text around them",
    source: { text: "Ice melts here. Lakes rest. Ice melts here." },
    passage: () => ({ startOf: [28, 43] }),
    anchor: {
      exact: "Ice melts here.",
      prefix: "Ice melts here. Lakes rest. ",
      suffix: "",
      hint: { ...FILE, at: expect.closeTo(23 / 36, 1) as number },
    },
  },
  {
    what: "a paragraph with lines left out of its first words, by its own words",
    source: {
      text: "Year 2012 2013 of the survey",
      leftOut: [
        { insertAt: 5, textWithSpace: "(80) " },
        { insertAt: 10, textWithSpace: "(90) " },
      ],
    },
    passage: (text) => ({ startOf: [0, text.length] }),
    anchor: {
      exact: "Year 2012 2013 of the survey",
      prefix: "",
      suffix: "",
      hint: { ...FILE, at: 0 },
    },
  },
])("quotes $what", ({ source, passage, anchor }) => {
  const { hint, ...quote } = anchor;
  expect(passageAnchor({ ...FILE, ...source }, passage(source.text))).toEqual({
    ...quote,
    hint: { kind: "pdf", ...hint },
  });
});

it("links to the page for a text with nothing to find", () => {
  expect(
    passageAnchor({ ...FILE, text: "sand - silt" }, { all: [5, 6] }),
  ).toEqual(wholePage(3));
  const page = { ...FILE, text: "silt \nsand", pageEnd: 5 };
  expect(passageAnchor(page, { all: [4, 6] })).toEqual(wholePage(3));
});
