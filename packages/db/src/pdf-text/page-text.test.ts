import type { LineFacts, ReadPage } from "#pdf-record/index.ts";
import { describe, expect, it } from "vitest";

import {
  linesOfBody,
  pageBody,
  pageBodyWithBreaks,
  pageLines,
  withNextPage,
} from "./page-text.ts";

import { printedPage } from "#__fixtures__/pdf-page.ts";
import { drain } from "#replica/writer.ts";

type Placed = readonly [
  height: number,
  text: string,
  facts?: Partial<LineFacts>,
];

/** A page with each line at a height, as a share of the page. */
function placedPage(placed: readonly Placed[]): ReadPage {
  const page = printedPage(placed.map(([, text]) => text));
  const lines = page.lines.map((line, at): LineFacts => {
    const [height, , facts] = placed[at]!;
    const top = height * 792;
    return { ...line, box: [72, top - 9.5, 540, top], ...facts };
  });
  return { ...page, lines };
}

const pageTexts = (pages: readonly (readonly string[])[]) => {
  const read = pages.map(printedPage);
  const lines = drain(pageLines(read));
  const bodies = read.map((page, at) => pageBody(page, lines[at]!));
  return bodies.map(
    (body, at) => withNextPage(body, bodies[at + 1] ?? "").text,
  );
};

describe("the furniture of a page", () => {
  it.for([
    {
      what: "a running head with its page number, and a page number alone",
      pages: [
        ["Journal of Rivers 8 (2014) 12", "Water is wet.", "12"],
        ["Journal of Rivers 8 (2014) 13", "Stones are hard.", "13"],
        ["Journal of Rivers 8 (2014) 14", "Sand is dry.", "14"],
      ],
      furniture: [
        [0, 2],
        [0, 2],
        [0, 2],
      ],
    },
    {
      what: "a running foot with the DOI of the paper",
      pages: ["one", "two", "three"].map((word, at) => [
        `Text ${word}`,
        `https://doi.org/10.5555/rivers.2014.301 ${at + 7}`,
      ]),
      furniture: [[1], [1], [1]],
    },
    {
      what: "no DOI of a reference that ends a page",
      pages: ["one", "two", "three"].map((word, at) => [
        `Text ${word}`,
        `https://doi.org/10.5555/rivers.2014.30${at}`,
      ]),
      furniture: [[], [], []],
    },
    {
      what: "no note or heading with a number that does not go up with the pages",
      pages: [
        ["Table 3", "Water is wet.", "48 Ibid., 187-188."],
        ["Table 7", "Stones are hard.", "53 Ibid., 15."],
        ["Table 8", "Sand is dry.", "55 Ibid., 7-8."],
      ],
      furniture: [[], [], []],
    },
    {
      what: "no text that only two pages have",
      pages: [["Methods", "We read."], ["Methods", "We count."], ["We write."]],
      furniture: [[], [], []],
    },
    {
      what: "no line in the body of a page",
      pages: ["a", "b", "c"].map((word) => [
        ...["one", "two", "three", "four"].map((line) => `${line} ${word}`),
        "The same line",
        ...["five", "six", "seven", "eight"].map((line) => `${line} ${word}`),
      ]),
      furniture: [[], [], []],
    },
  ])("is $what", ({ pages, furniture }) => {
    const lines = drain(pageLines(pages.map(printedPage)));
    expect(lines.map((page) => page.furniture)).toEqual(furniture);
  });

  it.for<{
    what: string;
    pages: readonly (readonly Placed[])[];
    furniture: number[][];
  }>([
    {
      what: "the heads of the left pages and of the right pages",
      pages: ["Rivers", "A. Author", "Rivers", "A. Author"].map((head) => [
        [0.95, head],
      ]),
      furniture: [[0], [0], [0], [0]],
    },
    {
      what: "the page number of a first page that has it at another place",
      pages: [
        [
          [0.9, "On Rivers"],
          [0.05, "1"],
        ],
        [
          [0.95, "2 A. Author"],
          [0.5, "Water is wet."],
        ],
        [
          [0.95, "Rivers 3"],
          [0.5, "Stones are hard."],
        ],
      ],
      furniture: [[1], [], []],
    },
    {
      what: "a page number in Roman numerals",
      pages: ["iv", "v", "vi"].map((number) => [[0.05, number]]),
      furniture: [[0], [0], [0]],
    },
    {
      what: "no letter that is a Roman number but does not go up with the pages",
      pages: ["v", "x", "i"].map((letter) => [[0.95, letter]]),
      furniture: [[], [], []],
    },
    {
      what: "no letter before pages with the next Arabic numbers",
      pages: ["x", "Table 11", "Table 12"].map((text) => [[0.95, text]]),
      furniture: [[], [], []],
    },
    {
      what: "no heading that is at another height on each page",
      pages: [0.9, 0.7, 0.4].map((height) => [[height, "Methods"]]),
      furniture: [[], [], []],
    },
    {
      what: "no chapter title in larger letters than the head at its place",
      pages: [18, 9.5, 9.5, 9.5].map((fontSize) => [
        [0.95, "Rivers", { fontSize }],
      ]),
      furniture: [[], [0], [0], [0]],
    },
    {
      what: "no line that comes again only in another chapter",
      pages: ["Notes", "a", "b", "c", "d", "e", "f", "g", "Notes"].map(
        (text) => [[0.95, text]],
      ),
      furniture: [[], [], [], [], [], [], [], [], []],
    },
    {
      what: "no row of a table that is turned on its side",
      pages: Array.from({ length: 3 }, () => [
        [0.95, "Mean depth", { rotation: 90, box: [200, 100, 210, 700] }],
      ]),
      furniture: [[], [], []],
    },
    {
      what: "a line that runs along the side of the page, but no axis of a figure",
      pages: [
        [
          [0.5, "Water is wet."],
          [0.7, "Downloaded from", { rotation: 90, box: [580, 200, 590, 500] }],
          [0.7, "Depth (m)", { rotation: 90, box: [120, 200, 130, 500] }],
        ],
      ],
      furniture: [[1]],
    },
  ])("is $what", ({ pages, furniture }) => {
    const lines = drain(pageLines(pages.map(placedPage)));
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
    ["Chinese text", ["河流", "水"], "河流水"],
    ["a Japanese comma", ["川と、", "水"], "川と、水"],
    ["Korean text, which has spaces", ["강과", "물"], "강과 물"],
    ["Chinese text and an English word", ["河流", "River"], "河流 River"],
    [
      "a Chinese full stop and an English word",
      ["河流。", "River"],
      "河流。River",
    ],
    [
      "Korean text and a Japanese bracket",
      ["강은", "「물」", "과.", "「강」"],
      "강은 「물」 과. 「강」",
    ],
    ["a comma and an English word", ["河流,", "River"], "河流, River"],
    ["a dot of a formula", ["r ·", "· s"], "r · · s"],
    ["a bracket of a formula", ["〈a〉", "b"], "〈a〉 b"],
  ] as const)("joins the lines at %s", ([, lines, body]) => {
    expect(pageTexts([lines])).toEqual([body]);
  });

  it.for(Array.from("、。，；：？！（）“”《》,;:?!()"))(
    "has no space between %s and a Chinese letter",
    (mark) => {
      expect(pageTexts([["河流", `${mark}水${mark}`, "河"]])).toEqual([
        `河流${mark}水${mark}河`,
      ]);
    },
  );
});

describe("the text over a page end", () => {
  it.for([
    [
      "has a broken word whole, over the page number and the running head",
      [
        ["Notes on Rivers", "We demon\u{ad}", "1"],
        ["Notes on Rivers", "strated it.", "2"],
        ["Notes on Rivers", "We end.", "3"],
      ],
      ["We demonstrated it.", "strated it.\nWe end.", "We end."],
    ],
    [
      "keeps the hyphen of a word that the paper writes with one",
      [["A self-report and self\u{ad}"], ["report"]],
      ["A self-report and self-report", "report"],
    ],
    [
      "does not count the end of a broken word as a word of the paper",
      [["An inter-group inter\u{ad}"], ["action"]],
      ["An inter-group interaction", "action"],
    ],
  ] as const)("%s", ([, pages, texts]) => {
    expect(pageTexts(pages)).toEqual(texts);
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
    const nextPages = ["13", "14"].map((number) => printedPage([number]));
    const [lines] = drain(pageLines([page, ...nextPages]));
    expect(pageBodyWithBreaks(page, lines!)).toBe(text);
  });
});

describe("the start of the next page", () => {
  it.for([
    ["is whole when it is short", "End of", "the page.", "End of\nthe page."],
    [
      "ends after the words that the longest phrase can have, without the punctuation",
      "End",
      `One – ${"word ".repeat(20)}`,
      `End\nOne –${" word".repeat(11)}`,
    ],
    [
      "counts each character of a script with no spaces",
      "End",
      "水".repeat(20),
      `End\n${"水".repeat(12)}`,
    ],
    ["is not on a page with no text", null, "the page.", ""],
  ] as const)("%s", ([, own, next, text]) => {
    expect(pageTexts([own === null ? [] : [own], [next]])[0]).toBe(text);
  });
});

it("gives each line its place in the body of the page", () => {
  const page = printedPage([
    "Journal of Rivers",
    "Water shapes the river\u{ad}",
    "bank in self\u{ad}",
    "made curves.",
    "河流保存",
    "记忆。",
  ]);
  const lines = { furniture: [0], hyphens: [2] };
  const body = pageBody(page, lines);
  expect(
    linesOfBody(page, lines).map(({ facts: { text }, start }) => [
      text,
      body.slice(start, start + text.length),
    ]),
  ).toEqual(page.lines.slice(1).map(({ text }) => [text, text]));
});
