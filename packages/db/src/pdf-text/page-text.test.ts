import { describe, expect, it } from "vitest";

import { furnitureOf, pageBody, withNextPage } from "./page-text.ts";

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
      what: "no line in the body of a page",
      pages: ["a", "b", "c"].map((word) => [
        ...["one", "two", "three"].map((line) => `${line} ${word}`),
        "The same line",
        ...["four", "five", "six"].map((line) => `${line} ${word}`),
      ]),
      furniture: [[], [], []],
    },
  ])("is $what", ({ pages, furniture }) => {
    expect(furnitureOf(pages.map((lines) => printedPage(lines)))).toEqual(
      furniture,
    );
  });
});

describe("the body of a page", () => {
  it.for([
    [
      "a hyphen that the Reader drops",
      ["inter\u{ad}", "action"],
      "interaction",
    ],
    ["a hyphen before a small letter", ["inter-", "action"], "interaction"],
    ["a hyphen before a capital", ["Smith-", "Jones"], "Smith- Jones"],
    ["a range of numbers", ["1914-", "1918"], "1914- 1918"],
    ["two paragraphs", ["One.", "", "Two."], "One. Two."],
  ] as const)("joins the lines at %s", ([, lines, body]) => {
    expect(pageBody(printedPage(lines), [])).toBe(body);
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
