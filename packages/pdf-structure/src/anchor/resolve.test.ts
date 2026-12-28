import type { StructuredChar } from "#chars.ts";
import { describe, expect, it } from "vitest";

import { pageView } from "@zotlit/db/__fixtures__/page-text";
import { printedPage } from "@zotlit/db/__fixtures__/pdf-page";
import type { SearchHit } from "@zotlit/item-query";
import { rowMatch } from "@zotlit/item-query/search-matches";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import {
  formatAnchorSubpath,
  parseAnchorSubpath,
} from "@zotlit/shared/anchor-link";
import { passageAnchor } from "@zotlit/shared/passage";

import type { AnchorPage, PdfSpan } from "./page-run.ts";
import { PdfAnchorResolver } from "./resolve.ts";
import { positionOfSpan } from "./zotero-interop.ts";

const LINE_HEIGHT = 10;

/** The characters of one page. A "-" at a line end is a hyphen that `readableChars` marks as ignorable. */
const charsOf = (...lines: string[]): StructuredChar[] =>
  lines.flatMap((line, row) => {
    const chars = Array.from(line).flatMap((c, column) =>
      c === " " ? [] : [{ c, column }],
    );
    const y = 700 - row * LINE_HEIGHT;
    return chars.map(({ c, column }, at): StructuredChar => {
      const isLast = at === chars.length - 1;
      const rect = [column * 5, y, column * 5 + 5, y + 8] as const;
      return {
        c,
        u: c,
        rect,
        inlineRect: rect,
        offset: at,
        fontSize: 8,
        fontName: "Times",
        baseline: y,
        rotation: 0,
        clipped: false,
        spaceAfter: line[column + 1] === " ",
        lineBreakAfter: isLast,
        ignorable: isLast && c === "-",
      };
    });
  });

const FILE = "a".repeat(32);
const NEWER_FILE = "b".repeat(32);

type Page = readonly StructuredChar[] | AnchorPage | null;

function open(
  pages: readonly Page[],
  md5: string | null | (() => string | null) = FILE,
  known: string | null = null,
) {
  const read: number[] = [];
  const md5Reads = { count: 0 };
  const resolver = new PdfAnchorResolver({
    pageCount: pages.length,
    page: async (at) => {
      read.push(at);
      const page = pages[at]!;
      return Array.isArray(page)
        ? { chars: page as readonly StructuredChar[], furniture: [] }
        : (page as AnchorPage | null);
    },
    md5: known,
    readMd5: async () => {
      md5Reads.count++;
      return typeof md5 === "function" ? md5() : md5;
    },
  });
  return { resolver, read, md5Reads };
}

const link = (
  exact: string,
  {
    prefix = "",
    suffix = "",
    ...hint
  }: { prefix?: string; suffix?: string } & Partial<PdfLocator> = {},
): DurableAnchor<PdfLocator> => ({
  exact,
  prefix,
  suffix,
  hint: { kind: "pdf", pageIndex: 0, md5: FILE.slice(0, 8), ...hint },
});

const textOf = (pages: readonly Page[], span: PdfSpan) =>
  span
    .map(({ pageIndex, start, end }) =>
      (pages[pageIndex] as readonly StructuredChar[])
        .slice(start, end)
        .map(({ c }) => c)
        .join(""),
    )
    .join("|");

const RIVER = charsOf(
  "Rivers carry sand to the sea in each environ-",
  "ment that we have measured since the flood.",
);
const HILLS = charsOf(
  "Hills lose their soil to the wind and rain in",
  "a dry season that lasts for half of the year.",
);
const COVER = charsOf("A cover page of the publisher");

const rows = (words: string) =>
  Array.from({ length: 5 }, (_, at) => `${words} ${at}`);
const PAST_A_NOTE = [
  charsOf("Rivers carry sand in", ...rows("Note line")),
  charsOf(...rows("Table row"), "each season to the sea"),
];
const OVER_THE_NOTE = link("carry sand in each season", {
  endPageIndex: 1,
  at: 0.1,
});

describe("a link into the same file", () => {
  it("finds a sentence over a line end, with and without its hyphen", async () => {
    const pages = [COVER, RIVER];
    const { resolver } = open(pages);
    for (const word of ["environment", "environ-ment"]) {
      const found = await resolver.resolve(
        link(`each ${word} that`, {
          prefix: "sand to the sea in ",
          suffix: " we have measured",
          pageIndex: 1,
          at: 0.4,
        }),
      );
      expect(found.status).toBe("exact");
      expect(textOf(pages, (found as { place: PdfSpan }).place)).toBe(
        "eachenviron-mentthat",
      );
    }
  });

  it("finds a sentence over a page end and leaves out the running head", async () => {
    const head = charsOf("Journal of Rivers 12");
    const next = [...head, ...HILLS];
    const { resolver } = open([
      RIVER,
      { chars: next, furniture: [[0, 700, 100, 708]] },
    ]);
    const found = await resolver.resolve(
      link("since the flood. Hills lose their soil", {
        prefix: "that we have measured ",
        suffix: " to the wind",
        endPageIndex: 1,
        at: 0.8,
      }),
    );
    expect(found).toMatchObject({
      status: "exact",
      place: [
        { pageIndex: 0, end: RIVER.length },
        { pageIndex: 1, start: head.length },
      ],
    });
  });

  it("finds the copy that goes over the page end when the file has no list of running heads", async () => {
    const names = "Ayo Fajemisin, Aluwani Guga, Moses Kamwela, Toivo Mabote";
    const pages: AnchorPage[] = [
      charsOf(names, "Editors and reviewers", "Ayo Fajemisin, Aluwani Guga,"),
      charsOf("Journal of Rivers 13", "Moses Kamwela, Toivo Mabote"),
    ].map((chars) => ({ chars }));
    const { resolver } = open(pages);
    const found = await resolver.resolve(
      link("Aluwani Guga, Moses Kamwela,", {
        prefix: "Ayo Fajemisin, ",
        suffix: " Toivo Mabote",
        endPageIndex: 1,
        at: 0.87,
      }),
    );
    expect(found).toMatchObject({
      status: "exact",
      place: [{ pageIndex: 0 }, { pageIndex: 1, start: 17 }],
    });
  });

  it("finds the start of a paragraph that goes over the page end, also when the next page repeats its last word", async () => {
    const pages = [
      charsOf("The delta grows and", "shrinks in each season"),
      charsOf("until the river dries.", "shrinks and cracks"),
    ];
    const { resolver } = open(pages.map((chars) => ({ chars })));
    const found = await resolver.resolve(
      link("The delta grows and shrinks", { endPageIndex: 1, at: 0 }),
    );
    expect(found).toMatchObject({ status: "exact", place: [{ pageIndex: 0 }] });
  });

  it("finds a text over a page end past a long note and a table", async () => {
    const { resolver } = open(PAST_A_NOTE.map((chars) => ({ chars })));
    expect(await resolver.resolve(OVER_THE_NOTE)).toMatchObject({
      status: "exact",
      place: [{ pageIndex: 0 }, { pageIndex: 1, start: 45 }],
    });
  });

  it.for([0.08, undefined])(
    "reads only the pages beside the hint, with the height %s",
    async (at) => {
      const pages = Array.from({ length: 20 }, () => HILLS);
      pages[9] = RIVER;
      const { resolver, read } = open(pages);
      const anchor = link("carry sand to the sea", {
        prefix: "Rivers ",
        suffix: " in each environment",
        pageIndex: 9,
        at,
      });
      expect(await resolver.resolve(anchor)).toMatchObject({ status: "exact" });
      expect(read.toSorted((a, b) => a - b)).toEqual([6, 7, 8, 9, 10, 11, 12]);
    },
  );
});

it("reads a sentence over a line that the page does not show, and has no place for a link to that line", async () => {
  const start = charsOf("Rivers carry sand");
  const draft = charsOf("A draft of the methods").map((char) => ({
    ...char,
    clipped: true,
  }));
  const { resolver } = open([
    [...start, ...draft, ...charsOf("to the sea each year")],
  ]);
  expect(await resolver.resolve(link("carry sand to the sea"))).toMatchObject({
    status: "exact",
    place: [{ end: start.length }, { start: start.length + draft.length }],
  });
  expect(await resolver.resolve(link("draft of the methods"))).toMatchObject({
    status: "unresolvable",
    reason: "text-removed",
  });
});

describe("a link that passageAnchor wrote", () => {
  it("opens each copy of a word at its own place, also between long rows of spaces and hyphens", async () => {
    const lines = [
      `- - - - - - - - - - - - - -${" ".repeat(60)}x`,
      ...Array.from({ length: 12 }, () => "wet river and dry river"),
    ];
    const page = charsOf(...lines);
    const text = lines.join("\n");
    const { resolver } = open([page]);
    const copies = Array.from(text.matchAll(/river/gu), ({ index }) => index);
    for (const [copy, start] of copies.entries()) {
      const found = await resolver.resolve(
        passageAnchor(
          { md5: FILE, pageIndex: 0, text },
          { all: [start, start + "river".length] },
        ),
      );
      const before = text.slice(0, start).replaceAll(/\s/gu, "").length;
      expect(found, `copy ${copy}`).toMatchObject({
        status: "exact",
        place: [{ start: before }],
      });
    }
  });
});

it("opens a passage of a page that the text leaves out two lines of", async () => {
  const text = "Hills rest. The river carries sand to the sea. Ice melts.";
  const start = text.indexOf("The river");
  const anchor = passageAnchor(
    {
      md5: FILE,
      pageIndex: 0,
      text,
      leftOut: ["carries", "to the"].map((word) => ({
        insertAt: text.indexOf(word),
        textWithSpace: "(a) ",
      })),
    },
    { all: [start, text.indexOf(" Ice")] },
  );
  const lines = ["Hills rest. The river", "(a)", "carries sand", "(a)"];
  const { resolver } = open([
    { chars: charsOf(...lines, "to the sea. Ice melts.") },
    { chars: charsOf(text) },
  ]);
  expect(await resolver.resolve(anchor)).toMatchObject({
    status: "exact",
    place: [{ pageIndex: 0 }],
  });
});

describe("paragraphs under a running head that the Reader does not know", () => {
  const head =
    "Proceedings of the Conference on River Sediments and Floods in a Warm Climate";
  const row = "Adjusted odds ratio for the whole sample";

  function linked(rows: readonly string[]) {
    const lines = [head, ...rows];
    const printed = printedPage(lines);
    const { blocks } = pageView(
      [
        {
          page: {
            ...printed,
            lines: printed.lines.map((line) => ({
              ...line,
              endsParagraph: true,
            })),
          },
          lines: {
            furniture: [0],
            hyphens: [],
            runsInAt: null,
            runsOnAt: null,
          },
        },
      ],
      { pageIndex: 0, md5: FILE, withRunIn: true },
    );
    const lengths = lines.map((line) => line.replaceAll(" ", "").length);
    return {
      resolver: open([{ chars: charsOf(...lines) }]).resolver,
      anchors: blocks.map(({ anchor }) => anchor),
      starts: rows.map((_, at) =>
        lengths.slice(0, at + 1).reduce((sum, length) => sum + length, 0),
      ),
    };
  }

  it.for([
    [
      "with the same first words",
      [2019, 2020, 2021].map((year) => `${row} in ${year}`),
    ],
    ["that are all the same", Array.from({ length: 12 }, () => row)],
    [
      "of which only the first is beside the running head",
      ["Total", row, "Total", row, "Total", row],
    ],
  ] as const)("opens the paragraph of each link: rows %s", async ([, rows]) => {
    const { resolver, anchors, starts } = linked(rows);
    const found = [];
    for (const anchor of anchors)
      found.push(
        await resolver.resolve(
          parseAnchorSubpath(formatAnchorSubpath(anchor))!,
        ),
      );
    expect(found).toMatchObject(
      starts.map((start) => ({ status: "exact", place: [{ start }] })),
    );
  });

  it("is ambiguous for a link with no text around it", async () => {
    const { resolver, anchors } = linked(
      [2019, 2020, 2021].map((year) => `${row} in ${year}`),
    );
    for (const anchor of anchors)
      expect(
        await resolver.resolve({ ...anchor, prefix: "", suffix: "" }),
      ).toMatchObject({ status: "ambiguous", candidates: { length: 3 } });
  });
});

it("reads each page and the MD5 of the file one time, and the MD5 only for a link that has one", async () => {
  const pages = Array.from({ length: 20 }, () => HILLS);
  pages[9] = RIVER;
  const { resolver, read, md5Reads } = open(pages);
  const at = { prefix: "Rivers ", pageIndex: 9 };
  const words = "carry sand to the sea";
  const exact = { status: "exact" };
  expect(
    await resolver.resolve(link(words, { ...at, md5: undefined })),
  ).toMatchObject(exact);
  expect(md5Reads.count).toBe(0);
  const overlapping = [link(words, at), link(words, at)];
  expect(
    await Promise.all(overlapping.map((anchor) => resolver.resolve(anchor))),
  ).toMatchObject([exact, exact]);
  expect(await resolver.resolve(link(words, at))).toMatchObject(exact);
  expect(md5Reads.count).toBe(1);
  expect(read.toSorted((a, b) => a - b)).toEqual([6, 7, 8, 9, 10, 11, 12]);
});

it("writes an anchor with the MD5 of the file as soon as it is known", async () => {
  const sand = [{ pageIndex: 0, chars: RIVER, from: 6, to: 25 }];
  let md5: string | null = null;
  const { resolver } = open([RIVER], () => md5);
  const written = resolver.anchorOf(sand)!;
  await resolver.readMd5();
  expect(written().hint).not.toHaveProperty("md5");
  md5 = FILE;
  await resolver.readMd5();
  expect(written().hint.md5).toBe(FILE);
  const atOpen = open([RIVER], null, FILE).resolver;
  expect(atOpen.anchorOf(sand)!().hint.md5).toBe(FILE);
});

it("reads no further after an abort, and again after it", async () => {
  const { resolver, read } = open([RIVER, HILLS, COVER]);
  const anchor = link("cover page of the publisher");
  const stop = new AbortController();
  const stopped = resolver.resolve(anchor, { signal: stop.signal });
  stop.abort();
  await expect(stopped).rejects.toThrow("abort");
  expect(read).toEqual([0]);
  expect(await resolver.resolve(anchor)).toMatchObject({
    status: "relocated",
    place: [{ pageIndex: 2 }],
  });
});

describe("a link after a page was inserted", () => {
  it("goes to a text over a page end past a long note and a table", async () => {
    const { resolver } = open([COVER, ...PAST_A_NOTE], NEWER_FILE);
    expect(await resolver.resolve(OVER_THE_NOTE)).toMatchObject({
      status: "relocated",
      place: [{ pageIndex: 1 }, { pageIndex: 2, start: 45 }],
    });
  });

  it("goes to the sentence on its new page", async () => {
    const pages = [COVER, HILLS, RIVER];
    const { resolver } = open(pages, NEWER_FILE);
    const found = await resolver.resolve(
      link("carry sand to the sea", {
        prefix: "Rivers ",
        suffix: " in each environment",
        pageIndex: 1,
        at: 0.08,
      }),
    );
    expect(found).toMatchObject({
      status: "relocated",
      place: [{ pageIndex: 2 }],
    });
  });

  it("chooses between two pages with the same four characters by the text around them", async () => {
    const pages = [
      COVER,
      charsOf("我们先讨论气候变化对农业的影响，再看水资源。"),
      charsOf("许多研究认为气候变化会让洪水更加频繁。"),
    ];
    const { resolver } = open(pages, NEWER_FILE);
    const found = await resolver.resolve(
      link("气候变化", {
        prefix: "许多研究认为",
        suffix: "会让洪水更加频繁。",
        pageIndex: 1,
        at: 0.3,
      }),
    );
    expect(found).toMatchObject({
      status: "relocated",
      place: [{ pageIndex: 2, start: 6, end: 10 }],
    });
  });
});

describe("a passage that is gone from another file, which has the same words at another place", () => {
  const suffix = " in the dark for a year. Then we read them.";

  it("says so when the words before it are others", async () => {
    const { resolver } = open(
      [
        charsOf(
          "The dry samples were kept in the",
          "dark for a year. Then we read them.",
        ),
      ],
      NEWER_FILE,
    );
    expect(
      await resolver.resolve(
        link("samples were kept", { prefix: "The frozen ", suffix, at: 0.12 }),
      ),
    ).toMatchObject({ status: "relocated", isVerbatim: true });
  });

  it("says so when a part before a page end is higher on its page", async () => {
    const pages = [
      charsOf("The samples were kept cold.", ...rows("Row of another table")),
      charsOf("All were in the dark for a year.", "Then we read them."),
    ];
    const { resolver } = open(
      pages.map((chars) => ({ chars })),
      NEWER_FILE,
    );
    expect(
      await resolver.resolve(
        link("were kept cold. All were", {
          prefix: "The samples ",
          suffix,
          endPageIndex: 1,
          at: 0.95,
        }),
      ),
    ).toMatchObject({ status: "relocated" });
  });
});

describe("a text that differs a little", () => {
  const context = {
    prefix: "Rivers carry sand to the sea ",
    suffix: " that we have measured since",
    md5: NEWER_FILE,
  };

  it("is found with one letter changed", async () => {
    const pages = [RIVER];
    const { resolver } = open(pages);
    const found = await resolver.resolve(link("in each envirunment", context));
    expect(found.status).toBe("relocated");
    expect(textOf(pages, (found as { place: PdfSpan }).place)).toBe(
      "ineachenviron-ment",
    );
  });

  it.for([
    ["資訊檢索系統", "信息检索系统的资讯检索系统很快"],
    ["资讯检索系统", "信息檢索系統的資訊檢索系統很快"],
  ] as const)(
    "is found in the other Chinese script: %s",
    async ([exact, text]) => {
      const { resolver } = open([charsOf(text)]);
      expect(await resolver.resolve(link(exact))).toMatchObject({
        status: "relocated",
        place: [{ start: 7, end: 13 }],
      });
    },
  );

  it.for([
    ["ガラス", "カラス"],
    ["ガラス".normalize("NFD"), "カラス"],
    ["カラス", "ガラス"],
    ["パン", "ハン"],
    ["ハン", "パン"],
    ["−1.0", "−10"],
    ["1.0", "−1.0"],
    ["−1.0", "1.0"],
    ["p < 0.05", "p > 0.05"],
    ["10", "−10"],
    ["0.05", "0.06"],
    ["2000.0", "200.0"],
    ["4", "¼"],
  ] as const)("is not found when %s is %s", async ([linked, printed]) => {
    const { resolver } = open([
      charsOf(
        `Rivers carry sand to the sea ${printed} that we have measured since`,
      ),
    ]);
    for (const around of [context, { md5: NEWER_FILE }])
      expect(await resolver.resolve(link(linked, around))).toEqual({
        status: "unresolvable",
        reason: "text-removed",
      });
  });
});

describe("a text that is in the file two times", () => {
  const TWO = [RIVER, HILLS, HILLS, HILLS, HILLS, RIVER];
  const anchor = {
    prefix: "Rivers ",
    suffix: " in each environment",
    at: 0.08,
  };

  it.for([
    ["after the file changed", NEWER_FILE],
    ["when the MD5 of the file cannot be known", null],
  ] as const)("is ambiguous %s", async ([, md5]) => {
    const { resolver } = open(TWO, md5);
    expect(
      await resolver.resolve(link("carry sand to the sea", anchor)),
    ).toMatchObject({
      status: "ambiguous",
      candidates: [[{ pageIndex: 0 }], [{ pageIndex: 5 }]],
    });
  });

  it.for([0, 5])("is exact in the same file on page %i", async (pageIndex) => {
    const { resolver } = open(TWO);
    expect(
      await resolver.resolve(
        link("carry sand to the sea", { ...anchor, pageIndex }),
      ),
    ).toMatchObject({ status: "exact", place: [{ pageIndex }] });
  });

  it.for([0.08, undefined])(
    "is ambiguous when a page beside the hint has it too, with the height %s",
    async (at) => {
      const { resolver } = open([HILLS, RIVER, RIVER]);
      expect(
        await resolver.resolve(
          link("carry sand to the sea", { ...anchor, pageIndex: 1, at }),
        ),
      ).toMatchObject({ status: "ambiguous" });
    },
  );
});

it("opens the copy that a search found on a long page, with no read of the whole file", async () => {
  const line = (at: number) => `The hills lose their soil number ${at}.`;
  const sentence = "Rivers carry sand to the sea in each environment.";
  const lines = [
    sentence,
    ...Array.from({ length: 8 }, (_, at) => line(at)),
    sentence,
    ...Array.from({ length: 6 }, (_, at) => line(at + 8)),
  ];
  const text = lines.join("\n");
  const start = text.lastIndexOf("carry sand");
  const hit: SearchHit = {
    kind: "page",
    key: "PDF22222",
    libraryID: 1,
    itemID: 2,
    attachmentID: 2,
    parentItemID: 1,
    pageIndex: 9,
  };
  const { snippet, anchor } = rowMatch(hit, {
    pageLabel: null,
    fields: [{ field: "page", text, ranges: [[start, start + 10]] }],
    page: {
      quality: "read",
      md5: FILE,
      end: text.length,
      sentences: [],
      rest: "",
      leftOut: [],
      nearbyKey: "",
    },
  });
  expect(snippet).not.toContain(text);

  const pages = Array.from({ length: 30 }, () => HILLS);
  pages[9] = charsOf(...lines);
  const { resolver, read } = open(pages);
  const found = await resolver.resolve(
    parseAnchorSubpath(formatAnchorSubpath(anchor!))!,
  );
  const at = text.slice(0, start).replaceAll(/\s/gu, "").length;
  expect(found).toEqual({
    status: "exact",
    place: [{ pageIndex: 9, start: at, end: at + 9 }],
  });
  expect(read.length).toBeLessThan(10);
});

it("never opens another copy in a row of the same words", async () => {
  const row = Array.from({ length: 300 }, () => "none").join(" ");
  const text = `Hills lose their soil.\n${row}`;
  const { resolver } = open([charsOf(...text.split("\n"))]);
  for (const word of [100, 101, 102, 103]) {
    const start = text.length - row.length + word * 5;
    const anchor = passageAnchor(
      { md5: FILE, pageIndex: 0, text },
      { all: [start, start + 4] },
    );
    const found = await resolver.resolve(
      parseAnchorSubpath(formatAnchorSubpath(anchor))!,
    );
    const right = text.slice(0, start).replaceAll(/\s/gu, "").length;
    expect(found.status === "exact" ? found.place[0].start : right).toBe(right);
  }
});

describe("a page number that is wrong", () => {
  it.for([1, 2, 3])("by %i does not open the text of that page", async (by) => {
    const pages = [HILLS, HILLS, HILLS, HILLS, HILLS];
    pages[4] = charsOf("Glaciers carry sand to the sea in a cold summer.");
    pages[4 - by] = RIVER;
    for (const md5 of [FILE, NEWER_FILE]) {
      const { resolver } = open(pages, md5);
      expect(
        await resolver.resolve(
          link("carry sand to the sea", {
            prefix: "Glaciers ",
            suffix: " in a cold summer.",
            pageIndex: 4 - by,
            at: 0.2,
          }),
        ),
      ).toMatchObject({ status: "relocated", place: [{ pageIndex: 4 }] });
    }
  });
});

describe("a text that nothing finds", () => {
  it.for([
    ["scanned-no-text", []],
    ["page-failed", null],
    ["broken-cmap", charsOf("Rivers carry \u{0}and to the \u{0}ea.")],
    ["text-removed", RIVER],
  ] as const)("gives the reason %s", async ([reason, page]) => {
    const { resolver } = open([page, HILLS]);
    expect(await resolver.resolve(link("Volcanoes erupt"))).toEqual({
      status: "unresolvable",
      reason,
    });
  });
});

it("gives Zotero one rectangle for each line of a place over a page end", () => {
  const pages = [RIVER, HILLS];
  const [first] = charsOf("Rivers");
  const start = RIVER.findIndex(({ lineBreakAfter }) => lineBreakAfter) - 2;
  const position = positionOfSpan(
    [
      { pageIndex: 0, start, end: RIVER.length },
      { pageIndex: 1, start: 0, end: 5 },
    ],
    (at) => pages[at]!,
  );
  expect(position).toMatchObject({ pageIndex: 0 });
  expect(position.rects).toHaveLength(2);
  expect(position.nextPageRects).toEqual([[first!.rect[0], 700, 25, 708]]);
});
