import type { LineFacts, ReadPage } from "#pdf-record/index.ts";
import { describe, expect, it } from "vitest";

import {
  bodyWithLines,
  pageBody,
  textWithBreaks,
  withNextPage,
} from "./page-text.ts";

import { linesOfPages } from "#__fixtures__/page-text.ts";
import { printedPage } from "#__fixtures__/pdf-page.ts";

type Box = LineFacts["box"];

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

const bodyOf = (word: string): Placed[] =>
  [0.7, 0.6, 0.5, 0.4].map((height, at) => [height, `${"ABCD"[at]} ${word}`]);

const pageTexts = (pages: readonly (readonly string[])[]) => {
  const read = pages.map(printedPage);
  const lines = linesOfPages(read);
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
    const lines = linesOfPages(pages.map(printedPage));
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
    {
      what: "no number of a figure, though the lines of the next pages have the next numbers",
      pages: [
        [
          [0.95, "Rivers 12"],
          [0.5, "20"],
        ],
        [
          [0.95, "Rivers 13"],
          [0.5, "21 cases"],
        ],
        [
          [0.95, "Rivers 14"],
          [0.5, "22 cases"],
        ],
      ],
      furniture: [[0], [0], [0]],
    },
    {
      what: "a head with its page number in Roman numerals at either end",
      pages: [
        "xiv Contents",
        "Contents xv",
        "xvi Contents",
        "Contents xvii",
      ].map((head) => [[0.95, head]]),
      furniture: [[0], [0], [0], [0]],
    },
    {
      what: "no heading with a Roman number that does not go up with the pages",
      pages: ["Table V", "Table X", "Table I"].map((text) => [[0.95, text]]),
      furniture: [[], [], []],
    },
    {
      what: "no heading that differs only in a word with the letters of a Roman number",
      pages: ["Rivers civil", "Rivers civic", "Rivers ill"].map((text) => [
        [0.95, text],
      ]),
      furniture: [[], [], []],
    },
    {
      what: "no table or note whose number goes up with the page numbers",
      pages: [12, 13, 14, 15].map((page) => [
        [0.95, `${page}`],
        [0.9, `Table ${page - 11}`],
        [0.1, `${page + 229} Source`],
      ]),
      furniture: [[0], [0], [0], [0]],
    },
    {
      what: "the page of a paper beside the page number of its collection",
      pages: [171, 172, 173, 174].map((page) => [
        [0.05, `${page}`],
        [0.052, `Rivers | Article ${page - 166}`],
      ]),
      furniture: [
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
    },
    {
      what: "a head that is one point smaller on one page",
      pages: [8, 8, 7].map((fontSize) => [[0.95, "Rivers", { fontSize }]]),
      furniture: [[0], [0], [0]],
    },
    {
      what: "each line of a foot that has more lines than an end of the page",
      pages: ["a", "b", "c"].map((word) => [
        ...bodyOf(word),
        [0.07, "This edition of Rivers"],
        [0.06, "is free to read."],
        [0.05, "The Society of Rivers"],
        [0.04, "paid for it."],
        [0.03, "Not for sale."],
      ]),
      furniture: [
        [4, 5, 6, 7, 8],
        [4, 5, 6, 7, 8],
        [4, 5, 6, 7, 8],
      ],
    },
    {
      what: "no head of a table below a head with many lines",
      pages: ["a", "b", "c"].map((word) => [
        [0.98, "Rivers"],
        [0.97, "A. Author"],
        [0.96, "The Society of Rivers"],
        [0.95, "Second edition"],
        [0.91, "River Depth"],
        ...bodyOf(word),
      ]),
      furniture: [
        [0, 1, 2, 3],
        [0, 1, 2, 3],
        [0, 1, 2, 3],
      ],
    },
    {
      what: "no line of a figure that is near the edge but below other text",
      pages: ["a", "b", "c"].map((word) => [
        [0.98, "Rivers"],
        [0.97, `One river ${word}`],
        [0.96, `Two rivers ${word}`],
        [0.95, `Three rivers ${word}`],
        [0.94, "Depth (m)"],
        ...bodyOf(word),
      ]),
      furniture: [[0], [0], [0]],
    },
    {
      what: "a head whose page number goes up by two, on pages with two paper pages",
      pages: ["a", "b", "c"].map((word, at) => [
        [0.95, `Rivers p${10 + 2 * at}`],
        ...bodyOf(word),
      ]),
      furniture: [[0], [0], [0]],
    },
  ])("is $what", ({ pages, furniture }) => {
    const lines = linesOfPages(pages.map(placedPage));
    expect(lines.map((page) => page.furniture)).toEqual(furniture);
  });

  it("is the head and the foot also on a page of another size", () => {
    const pages = [792, 792, 612, 1224].map((height, at) => {
      const place = (points: number, text: string) =>
        [points / 792, text] as const;
      return {
        ...placedPage([
          place(height - 40, "Rivers"),
          place(height / 2, `Text ${"abcd"[at]}`),
          place(40, "A. Author"),
        ]),
        view: [0, 0, 612, height] as const,
      };
    });
    const lines = linesOfPages(pages);
    expect(lines.map(({ furniture }) => furniture)).toEqual([
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 2],
    ]);
  });

  it.for<{ rotate: number; head: Box; last: Box; stamp: Box }>([
    {
      rotate: 90,
      head: [60, 72, 70, 700],
      last: [575, 72, 585, 700],
      stamp: [72, 10, 540, 20],
    },
    {
      rotate: 180,
      head: [72, 60, 540, 70],
      last: [72, 772, 540, 782],
      stamp: [592, 72, 602, 700],
    },
    {
      rotate: 270,
      head: [542, 72, 552, 700],
      last: [27, 72, 37, 700],
      stamp: [72, 772, 540, 782],
    },
  ])(
    "is the head and the stamp that a reader sees on a page turned by $rotate degrees",
    ({ rotate, head, last, stamp }) => {
      const pages = ["a", "b", "c"].map((word) => ({
        ...placedPage([
          [0, "Rivers", { box: head, rotation: rotate }],
          [0, `The last line ${word}`, { box: last, rotation: rotate }],
          [
            0,
            `Downloaded by ${word}`,
            { box: stamp, rotation: (rotate + 90) % 360 },
          ],
        ]),
        rotate,
      }));
      const lines = linesOfPages(pages);
      expect(lines.map(({ furniture }) => furniture)).toEqual([
        [0, 2],
        [0, 2],
        [0, 2],
      ]);
    },
  );
});

describe("the body of a page", () => {
  it.for([
    ["a broken word", ["inter\u{ad}", "action"], "interaction"],
    [
      "a broken word with a hyphen that the Reader keeps",
      ["inter\u{2011}", "action"],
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
      ["from 1914\u{2011}", "1918 on"],
      "from 1914-1918 on",
    ],
    ["Chinese text", ["河流", "水"], "河流水"],
    ["Korean text, which has spaces", ["강과", "물"], "강과 물"],
  ] as const)("joins the lines at %s", ([, lines, body]) => {
    expect(pageTexts([lines])).toEqual([body]);
  });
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

describe("the lines that meet at a page end", () => {
  const small = (text: string) => ({ text, fontSize: 7 });
  const large = (text: string) => ({ text, fontSize: 14 });
  const wide = (width: number, text: string) => ({
    text,
    box: [72, 100, 72 + width, 110] as const,
  });
  type Printed = string | ReturnType<typeof small | typeof wide>;
  const pageOf = (lines: readonly Printed[]) => {
    const texts = lines.map((line) =>
      typeof line === "string" ? { text: line } : line,
    );
    const page = printedPage(texts.map(({ text }) => text));
    return {
      ...page,
      lines: page.lines.map((line, at) => ({ ...line, ...texts[at] })),
    };
  };

  it.for<[string, readonly Printed[], readonly Printed[], unknown]>([
    [
      "are those of the body, past a note and a caption",
      ["Water runs to", small("1 A note.")],
      [small("Fig. 1 A map."), "The Sea of Japan."],
      [0, 1],
    ],
    [
      "are none after the end of a sentence",
      ["Water runs.", small("1 A note.")],
      ["The Sea of Japan."],
      [null, null],
    ],
    [
      "are none before a heading of the size of the body",
      ["Water runs"],
      ["3. Results", "The Sea of Japan."],
      [null, null],
    ],
    [
      "are none after the authors of a title page with an abstract",
      ["Ada Marsh and Bo Lee", small(`Abstract. ${"Rivers rest. ".repeat(8)}`)],
      ["The Sea of Japan is deep. ".repeat(6)],
      [null, null],
    ],
    [
      "are none before a larger title",
      ["Water runs to"],
      [large("The Sea"), "The Sea of Japan."],
      [null, null],
    ],
    [
      "are none after a line that is shorter than the lines above it",
      ["Water runs to the sea.", "Ice melts.", wide(100, "rivers.html")],
      ["are deep."],
      [null, null],
    ],
    [
      "are none before a title in a narrow column",
      ["Water runs to"],
      [wide(425, "The Sea"), "The Sea of Japan.", "Ice melts."],
      [null, null],
    ],
    [
      "are those of a paragraph that ends in a short line",
      ["Water runs to"],
      [wide(100, "Japan."), "The Sea of Japan.", "Ice melts."],
      [0, 0],
    ],
    [
      "are none after a caption",
      ["Fig. 1 A map of", "the rivers"],
      ["and seas are deep."],
      [null, null],
    ],
    [
      "are none before a caption after a divided word",
      ["Water runs to Ja\u{ad}"],
      ["Table 1 Depths."],
      [null, null],
    ],
    [
      "are none past a smaller list after a colon",
      ["Water runs to:", small("the sea,")],
      ["The Sea of Japan."],
      [null, null],
    ],
    [
      "are those of a note that goes on",
      ["Water runs.", small("1 A note on")],
      [small("the map."), "The Sea of Japan."],
      [1, 0],
    ],
  ])("%s", ([, page, next, places]) => {
    const [own, after] = linesOfPages([pageOf(page), pageOf(next)]);
    expect([own!.runsOnAt, after!.runsInAt]).toEqual(places);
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
    const [lines] = linesOfPages([page, ...nextPages]);
    expect(textWithBreaks(page, lines!).body).toBe(text);
  });
});

describe("a paragraph with a formula", () => {
  type Placed = readonly [
    text: string,
    box: readonly [left: number, bottom: number, right: number, top: number],
    more?: { readonly fontSize?: number; readonly rotation?: number },
  ];

  const FULL_ROWS: readonly Placed[] = [
    ["Heatmaps are the", [309, 730, 545, 740]],
    ["targets of a network", [309, 718, 545, 728]],
    ["that finds points.", [309, 706, 545, 716]],
  ];

  const bodyOf = (lines: readonly Placed[]) => {
    const page = printedPage(lines.map(([text]) => text));
    return textWithBreaks(
      {
        ...page,
        lines: page.lines.map((line, at) => {
          const [, box, more] = lines[at]!;
          return {
            ...line,
            box,
            fontSize: 10,
            ...more,
            baseline: box[1] + 3,
            endsParagraph: true,
          };
        }),
      },
      { furniture: [], hyphens: [], runsInAt: null, runsOnAt: null },
    ).body.split("\n\n");
  };

  it.for<[string, readonly Placed[], readonly string[]]>([
    [
      "is one block when raised and lowered characters divide a row",
      [
        ["Suppose C p", [321, 670, 373, 683]],
        ["k = {x p", [368, 669, 406, 683]],
        ["k} is a point.", [402, 669, 480, 680]],
      ],
      ["Suppose C p\nk = {x p\nk} is a point."],
    ],
    [
      "is one block when a lowered character follows a raised one",
      [
        ["Suppose C", [321, 670, 366, 680]],
        ["(t)", [366, 676, 376, 683]],
        ["p is a point.", [366, 666, 430, 680]],
      ],
      ["Suppose C\n(t)\np is a point."],
    ],
    [
      "goes on below a row that ends at the edge of the column",
      [
        ["Suppose C p", [309, 670, 373, 683]],
        ["k is the point in Eq. (3)", [368, 669, 545, 680]],
        ["of a person.", [309, 658, 350, 668]],
      ],
      ["Suppose C p\nk is the point in Eq. (3)\nof a person."],
    ],
    [
      "goes on in a column beside one with more full rows",
      [
        ["in each image.", [309, 694, 545, 704]],
        ["We find the points", [50, 730, 286, 740]],
        ["of each person.", [50, 718, 286, 728]],
        ["Suppose C p", [50, 670, 114, 683]],
        ["k is the point", [109, 669, 286, 680]],
        ["of a person.", [50, 658, 91, 668]],
      ],
      [
        "in each image.",
        "We find the points",
        "of each person.",
        "Suppose C p\nk is the point\nof a person.",
      ],
    ],
    [
      "ends at a row that is shorter than the column",
      [
        ["Suppose C p", [309, 670, 373, 683]],
        ["k is a point.", [368, 669, 440, 680]],
        ["Each person has one.", [309, 658, 500, 668]],
      ],
      ["Suppose C p\nk is a point.", "Each person has one."],
    ],
    [
      "ends above more space than that of two rows",
      [
        ["Suppose C p", [309, 670, 373, 683]],
        ["k is the last point.", [368, 669, 545, 680]],
        ["Each person has one.", [309, 652, 500, 662]],
      ],
      ["Suppose C p\nk is the last point.", "Each person has one."],
    ],
    [
      "stays apart from the displayed equation below it",
      [
        ["Then the region of C p", [309, 670, 373, 683]],
        ["k is written as follows:", [368, 669, 545, 680]],
        ["h = 3σ", [380, 657, 440, 667]],
      ],
      ["Then the region of C p\nk is written as follows:", "h = 3σ"],
    ],
    [
      "stays apart from the displayed equation above it",
      [
        ["h p", [339, 670, 349, 683]],
        ["k = 3σ, (1)", [345, 669, 545, 680]],
        ["where σ is a width.", [309, 658, 450, 668]],
      ],
      ["h p\nk = 3σ, (1)", "where σ is a width."],
    ],
    [
      "stays apart from the heading above it",
      [
        ["2.1. The Regression of C p", [309, 670, 449, 683], { fontSize: 12 }],
        ["k and of Its Neighbours", [444, 669, 545, 680], { fontSize: 12 }],
        ["Each person has one.", [309, 658, 500, 668]],
      ],
      [
        "2.1. The Regression of C p\nk and of Its Neighbours",
        "Each person has one.",
      ],
    ],
    [
      "does not join cells or columns that stand side by side",
      [
        [".455***", [309, 670, 345, 680]],
        [".319", [361, 669, 380, 679]],
      ],
      [".455***", ".319"],
    ],
    [
      "does not join a cell of two rows with the cell beside it",
      [
        ["Mean and standard", [309, 664, 400, 680]],
        ["deviation", [382, 662, 420, 672]],
      ],
      ["Mean and standard", "deviation"],
    ],
    [
      "does not join two rows of one cell",
      [
        ["411 units kg", [309, 667, 400, 680]],
        ["mg-TEQ", [390, 657, 440, 668]],
      ],
      ["411 units kg", "mg-TEQ"],
    ],
    [
      "does not join a cell with a higher one beside it",
      [
        ["10%", [309, 640, 330, 650]],
        ["Fried food", [335, 670, 380, 680]],
      ],
      ["10%", "Fried food"],
    ],
    [
      "does not join two rows of turned text",
      [
        ["Table 2.", [309, 500, 319, 600], { rotation: 90 }],
        ["Water runs.", [321, 500, 331, 600], { rotation: 90 }],
      ],
      ["Table 2.", "Water runs."],
    ],
  ])("%s", ([, lines, blocks]) => {
    expect(bodyOf([...FULL_ROWS, ...lines]).slice(FULL_ROWS.length)).toEqual(
      blocks,
    );
  });
});

it("keeps the hyphen of a word that the page end divides in a note under a text that goes on", () => {
  const page = printedPage(["Water runs to", "1 Marsh has demon\u{ad}"]);
  const lines = { furniture: [], hyphens: [], runsInAt: null, runsOnAt: 0 };
  expect(textWithBreaks(page, lines).body).toBe(
    "Water runs to\n\n1 Marsh has demon-",
  );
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
  const { body, lines } = bodyWithLines(page, {
    furniture: [0],
    hyphens: [2],
    runsInAt: null,
    runsOnAt: null,
  });
  expect(
    lines.map(({ facts: { text }, start }) => [
      text,
      body.slice(start, start + text.length),
    ]),
  ).toEqual(page.lines.slice(1).map(({ text }) => [text, text]));
});
