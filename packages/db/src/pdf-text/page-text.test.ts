import { describe, expect, it } from "vitest";

import {
  pageBody,
  pageBodyWithBreaks,
  pageLines,
  withNextPage,
} from "./page-text.ts";

import { printedPage } from "#__fixtures__/pdf-page.ts";

describe("the furniture of a page", () => {
  it.for([
    {
      what: "a running head with its page number, and a page number alone",
      pages: [
        ["Journal of Rivers 12", "Water is wet.", "12"],
        ["Journal of Rivers 13", "Stones are hard.", "13"],
        ["Journal of Rivers 14", "Sand is dry.", "14"],
      ],
      furniture: [
        [0, 2],
        [0, 2],
        [0, 2],
      ],
    },
    {
      what: "no text that only two pages have",
      pages: [["Methods", "We read."], ["Methods", "We count."], ["We write."]],
      furniture: [[], [], []],
    },
    {
      what: "no decimal number that ends a sentence of the page before",
      pages: [["0.0018.", "Water is wet."]],
      furniture: [[]],
    },
    {
      what: "no line in the body of a page",
      pages: ["a", "b", "c"].map((word) => [
        ...["one", "two", "three"].map((line) => `${line} ${word}`),
        "The same line",
        ...["four", "five", "six"].map((line) => `${line} ${word}`),
      ]),
      furniture: [[], [], []],
    },
  ])("is $what", ({ pages, furniture }) => {
    const lines = pageLines(pages.map(printedPage));
    expect(lines.map((page) => page.furniture)).toEqual(furniture);
  });
});

describe("the body of a page", () => {
  it.for([
    ["a broken word", ["inter\u{ad}", "action"], "interaction"],
    [
      "a broken word with a hyphen that the Reader keeps",
      ["inter\u{2010}", "action"],
      "interaction",
    ],
    [
      "a word that the paper writes with a hyphen",
      ["self-report,", "self\u{ad}", "report"],
      "self-report, self-report",
    ],
    [
      "a word that the paper more often writes with no hyphen",
      ["selfreport, selfreport, self-report,", "self\u{ad}", "report"],
      "selfreport, selfreport, self-report, selfreport",
    ],
    [
      "a word whose last part follows a hyphen in another word",
      ["parent-report,", "self\u{ad}", "report"],
      "parent-report, self-report",
    ],
    [
      "a word whose first part has a hyphen in another word, and whose last part is a word",
      ["self-esteem, a report,", "self\u{ad}", "report"],
      "self-esteem, a report, self-report",
    ],
    [
      "a broken word whose first part has a hyphen in another word",
      ["inter-group,", "inter\u{ad}", "action, inter\u{ad}", "action"],
      "inter-group, interaction, interaction",
    ],
    ["a hyphen before a capital", ["Smith\u{ad}", "Jones"], "Smith-Jones"],
    [
      "a broken word in capitals",
      ["Transparency:", "TRANS\u{ad}", "PARENCY"],
      "Transparency: TRANSPARENCY",
    ],
    [
      "a hyphen before a number",
      ["of COVID\u{ad}", "19 cases"],
      "of COVID-19 cases",
    ],
    ["a hyphen after a number", ["a 12\u{ad}", "month"], "a 12-month"],
    [
      "a range of numbers with a hyphen that the Reader keeps",
      ["from 1914\u{2010}", "1918 on"],
      "from 1914-1918 on",
    ],
    ["Chinese text", ["河流", "水"], "河流 水"],
  ] as const)("joins the lines at %s", ([, lines, body]) => {
    const page = printedPage(lines);
    expect(pageBody(page, pageLines([page])[0]!)).toBe(body);
  });
});

describe("the body of a page with its breaks", () => {
  it.for([
    [
      "the lines and the paragraphs, and no page number",
      ["One line", "and one more.¶", "A table 1 2¶", "12"],
      "One line\nand one more.\n\nA table 1 2",
    ],
    [
      "a broken word on the line where it starts",
      ["an inter\u{ad}", "action of", "rivers"],
      "an interaction of\nrivers",
    ],
    ["the hyphen of a word at the page end", ["an inter\u{ad}"], "an inter-"],
  ] as const)("has %s", ([, marked, text]) => {
    const printed = printedPage(marked.map((line) => line.replace("¶", "")));
    const page = {
      ...printed,
      lines: printed.lines.map((line, at) => ({
        ...line,
        endsParagraph: marked[at]!.endsWith("¶"),
      })),
    };
    expect(pageBodyWithBreaks(page, pageLines([page])[0]!)).toBe(text);
  });
});

describe("the start of the next page", () => {
  it.for([
    ["is whole when it is short", "End of", "the page.", "the page."],
    [
      "ends after a whole word",
      "End",
      `${"a".repeat(98)} letter by letter`,
      `${"a".repeat(98)} letter`,
    ],
    [
      "ends at any Chinese character",
      "End",
      "水".repeat(200),
      "水".repeat(100),
    ],
    ["is not on a page with no text", "", "the page.", null],
  ] as const)("%s", ([, body, next, start]) => {
    expect(withNextPage(body, next)).toEqual({
      text: start === null ? body : `${body}\n${start}`,
      ownLength: body.length,
    });
  });
});
