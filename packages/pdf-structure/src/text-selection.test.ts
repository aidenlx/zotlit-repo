import type { StructuredChar, StructuredPage } from "#chars.ts";
import type { TextLayerSelection, TextSelection } from "#text-selection.ts";
import { describe, expect, it } from "vitest";

import {
  adjustRange,
  annotatableText,
  offsetsByRects,
  placeText,
  readableChars,
  rectRotation,
  textRange,
  visibleRange,
} from "#text-selection.ts";

function line(
  text: string,
  { x = 100, y = 700, last = {} } = {},
): Partial<StructuredChar>[] {
  const chars: Partial<StructuredChar>[] = [];
  let at = x;
  for (const c of text) {
    if (c === " ") {
      Object.assign(chars.at(-1)!, { spaceAfter: true, wordBreakAfter: true });
      at += 5;
      continue;
    }
    chars.push({
      c,
      rect: [at, y, at + 5, y + 8],
      inlineRect: [at, y - 1, at + 5, y + 9],
      rotation: 0,
    });
    at += 5;
  }
  Object.assign(
    chars.at(-1)!,
    { lineBreakAfter: true, wordBreakAfter: true },
    last,
  );
  return chars;
}

function page(
  pageIndex: number,
  ...lines: Partial<StructuredChar>[][]
): StructuredPage {
  return {
    pageIndex,
    viewBox: [0, 0, 612, 792],
    chars: lines
      .flat()
      .map(
        (char, offset) => ({ offset, pageIndex, ...char }) as StructuredChar,
      ),
  };
}

const hyphenated = (text: string, y: number) =>
  line(text, { y, last: { ignorable: true } });

function layer(
  pageIndex: number,
  layerText: string,
  selected: string | null,
): TextLayerSelection {
  if (selected === null) {
    return { pageIndex, layerText, start: null, end: null, rects: [] };
  }
  const start = layerText.indexOf(selected);
  return {
    pageIndex,
    layerText,
    start,
    end: start + selected.length,
    rects: [],
  };
}

const pagesOf = (...pages: StructuredPage[]) =>
  new Map(pages.map((one) => [one.pageIndex, one]));

function placed(
  selection: TextSelection,
  pages: ReadonlyMap<number, StructuredPage>,
) {
  const placement = placeText(
    selection,
    new Map([...pages].map(([at, { chars }]) => [at, readableChars(chars)])),
  );
  return (
    placement && {
      ...placement,
      ...annotatableText(
        placement.ranges.map(({ pageIndex, chars, from, to }) => ({
          pageIndex,
          ...textRange(chars, from, to),
        })),
      )!,
    }
  );
}

const selectedText = (...args: Parameters<typeof placed>) =>
  placed(...args)?.selected ?? null;

const whole = (pageIndex: number, layerText: string) =>
  layer(pageIndex, layerText, null);

describe("a range of Structured Characters", () => {
  const { chars } = page(0, line("the quick"), line("brown fox", { y: 690 }));

  it("draws one rectangle per line, the union of the line boxes", () => {
    expect(textRange(chars, 3, 13).rects).toEqual([
      [120, 699, 145, 709],
      [100, 689, 125, 699],
    ]);
  });

  it("puts a space at a line end and after a word", () => {
    expect(textRange(chars, 0, 16).text).toBe("the quick brown fox");
  });

  it.for([
    ["Chinese", "河流", "水", "河流水"],
    ["Japanese, with a space after the line", "川と、 ", "水", "川と、水"],
    ["Korean", "강과", "물", "강과 물"],
    ["Chinese and an English word", "河流", "River", "河流 River"],
  ] as const)("joins the lines of %s", ([, first, second, text]) => {
    const { chars } = page(0, line(first), line(second, { y: 690 }));
    expect(textRange(chars, 0, chars.length).text).toBe(text);
  });

  it.for([
    ["a wrapped Chinese line", "河流", "水", "Song", "河流水"],
    ["a Chinese heading", "河流", "水", "Hei", "河流 水"],
    ["a wrapped English line", "the river", "bank", "Song", "the river  bank"],
  ] as const)(
    "joins the lines at a paragraph end that is %s",
    ([, first, second, fontName, text]) => {
      const last = { paragraphBreakAfter: true, fontName };
      const { chars } = page(
        0,
        line(first, { last }),
        line(second, { y: 690 }).map((char) => ({ ...char, fontName: "Song" })),
      );
      expect(textRange(chars, 0, chars.length).text).toBe(text);
    },
  );

  it("reads the same range from either end", () => {
    expect(textRange(chars, 13, 3)).toEqual(textRange(chars, 3, 13));
  });

  it("is empty when both ends meet", () => {
    expect(textRange(chars, 4, 4)).toEqual({ rects: [], text: "" });
  });

  it("drops a discretionary hyphen from the text but not from the rects", () => {
    const { chars: hyphen } = page(
      0,
      hyphenated("impor-", 700),
      line("tant", { y: 690 }),
    );

    const range = textRange(hyphen, 0, hyphen.length);

    expect(range.text).toBe("important");
    expect(range.rects).toEqual([
      [100, 699, 130, 709],
      [100, 689, 120, 699],
    ]);
  });

  it("rounds every coordinate to three decimals, as Zotero writes them", () => {
    const [char] = page(0, line("a")).chars;
    const precise = [
      { ...char!, inlineRect: [1.23456, 2.00049, 3.1, 4.9999] as const },
    ];

    expect(textRange(precise, 0, 1).rects).toEqual([[1.235, 2, 3.1, 5]]);
  });
});

describe("the characters under a highlight's rectangles", () => {
  const { chars } = page(0, line("the quick"), line("brown fox", { y: 690 }));

  it("runs from the first centre in the first rect to the last in the last", () => {
    expect(
      offsetsByRects(chars, [
        [118, 698, 146, 710],
        [99, 688, 126, 700],
      ]),
    ).toEqual({ from: 3, to: 13 });
  });

  it("finds nothing where no centre falls inside", () => {
    expect(offsetsByRects(chars, [[300, 300, 310, 310]])).toBeNull();
  });
});

describe("a DOM text selection mapped onto the page's characters", () => {
  it("quotes and draws one line", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    expect(
      selectedText(
        {
          text: "quick brown",
          pages: [layer(0, "the quick brown fox", "quick brown")],
        },
        pages,
      ),
    ).toEqual({
      pageIndex: 0,
      rects: [[120, 699, 175, 709]],
      text: "quick brown",
    });
  });

  it("puts the space back across a line break the text layer glued", () => {
    const pages = pagesOf(
      page(0, line("do this"), line("process", { y: 690 })),
    );

    const selected = selectedText(
      {
        text: "this\nprocess",
        pages: [layer(0, "do thisprocess", "thisprocess")],
      },
      pages,
    );

    expect(selected?.text).toBe("this process");
    expect(selected?.rects).toHaveLength(2);
  });

  it.each(["-", "\u{2010}"])(
    "drops a line-end hyphen %j the text layer keeps, as Zotero does",
    (hyphen) => {
      const pages = pagesOf(
        page(
          0,
          hyphenated(`impor${hyphen}`, 700),
          line("tant role", { y: 690 }),
        ),
      );

      const found = placed(
        {
          text: `impor${hyphen}\ntant`,
          pages: [layer(0, `impor${hyphen}tant role`, `impor${hyphen}tant`)],
        },
        pages,
      );

      expect(found).toMatchObject({
        via: "text",
        selected: { text: "important" },
      });
    },
  );

  it("spills onto the next page as nextPageRects, the text joined by one space", () => {
    const pages = pagesOf(
      page(0, line("end of one")),
      page(1, line("start of two")),
    );

    const selected = selectedText(
      {
        text: "of one\nstart",
        pages: [
          { ...layer(0, "end of one", "of one"), end: null },
          { ...layer(1, "start of two", "start"), start: null },
        ],
      },
      pages,
    );

    expect(selected).toEqual({
      pageIndex: 0,
      rects: [[120, 699, 150, 709]],
      nextPageRects: [[100, 699, 125, 709]],
      text: "of one start",
    });
  });

  it("keeps the first two pages of a longer selection", () => {
    const pages = pagesOf(
      page(0, line("one")),
      page(1, line("two")),
      page(2, line("three")),
    );

    const selected = selectedText(
      {
        text: "one two three",
        pages: [0, 1, 2].map((pageIndex) =>
          layer(pageIndex, ["one", "two", "three"][pageIndex]!, null),
        ),
      },
      pages,
    );

    expect(selected?.text).toBe("one two");
    expect(selected?.nextPageRects).toHaveLength(1);
  });

  it("leaves out a page the selection only touches past its last character", () => {
    const pages = pagesOf(page(0, line("one")), page(1, line("two")));

    const selected = selectedText(
      {
        text: "two",
        pages: [
          { ...layer(0, "one", "one"), start: 3, end: null },
          { ...layer(1, "two", "two"), start: null },
        ],
      },
      pages,
    );

    expect(selected).toEqual({
      pageIndex: 1,
      rects: [[100, 699, 115, 709]],
      text: "two",
    });
  });

  it("falls back to the selection's boxes when the text layer disagrees", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    const selected = selectedText(
      {
        text: "quick",
        pages: [
          {
            pageIndex: 0,
            layerText: "zzzzzzzzzzzzzzzz",
            start: 0,
            end: 5,
            rects: [[119, 698, 146, 710]],
          },
        ],
      },
      pages,
    );

    expect(selected?.text).toBe("quick");
    expect(selected?.rects).toEqual([[120, 699, 145, 709]]);
  });

  it("refuses a selection neither the text nor the boxes can place", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    expect(
      selectedText(
        {
          text: "lorem",
          pages: [
            { ...layer(0, "lorem", "lorem"), rects: [[119, 698, 146, 710]] },
          ],
        },
        pages,
      ),
    ).toBeNull();
  });

  it("places nothing on a page it has no characters for", () => {
    expect(
      selectedText(
        { text: "quick", pages: [layer(3, "the quick", "quick")] },
        pagesOf(page(0, line("the quick"))),
      ),
    ).toBeNull();
  });
});

describe("a selection placed where the text layer and the characters disagree", () => {
  const point = (pageIndex: number, x: number, y = 704) => ({
    pageIndex,
    x,
    y,
  });
  // A Cyrillic letter in the text layer (с, о) stands for a glyph the text
  // layer reads differently from the page's characters, so the text cannot
  // place the selection and the pointer has to.

  it("leaves the visible selection alone when the text maps onto two pages or fewer", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    expect(
      placed(
        { text: "quick", pages: [layer(0, "the quick brown fox", "quick")] },
        pages,
      ),
    ).toMatchObject({ via: "text", trimmed: false, visible: null });
  });

  it("places all pages of a long selection, and tells where to end it on the second one", () => {
    const pages = pagesOf(
      page(0, line("PageOne")),
      page(1, line("PageTwo")),
      page(2, line("PageThree")),
    );

    const layers = [
      whole(0, "PageOne"),
      whole(1, "PageTwo"),
      whole(2, "PageThree"),
    ];

    const found = placed(
      { text: "PageOne\nPageTwo\nPageThree", pages: layers },
      pages,
    )!;

    expect(found.ranges.map(({ pageIndex }) => pageIndex)).toEqual([0, 1, 2]);
    expect(found).toMatchObject({ via: "text", trimmed: true });
    expect(found.selected.text).toBe("PageOne PageTwo");
    expect(visibleRange(found.ranges.slice(0, 2), layers)).toEqual({
      start: { pageIndex: 0, offset: 0 },
      end: { pageIndex: 1, offset: 7 },
    });
  });

  it("keeps a line-final dash other than a hyphen in the quote", () => {
    const pages = pagesOf(page(0, line("—1—", { last: { ignorable: true } })));

    const found = placed({ text: "—1—", pages: [whole(0, "—1—")] }, pages);

    expect(found).toMatchObject({
      via: "text",
      selected: { text: "—1—" },
    });
  });

  it("keeps a doubled letter whose boxes overlap in a tightly set word", () => {
    const glyph = (c: string, x: number): Partial<StructuredChar> => ({
      c,
      rect: [x, 700, x + 5, 708],
      inlineRect: [x, 699, x + 5, 709],
      rotation: 0,
    });
    // "off": the two f boxes overlap by three fifths of their width.
    const word = [
      glyph("o", 100),
      glyph("f", 104),
      { ...glyph("f", 106), lineBreakAfter: true, wordBreakAfter: true },
    ];

    expect(
      placed({ text: "off", pages: [whole(0, "off")] }, pagesOf(page(0, word))),
    ).toMatchObject({ via: "text", selected: { text: "off" } });
  });

  it("keeps a doubled digit drawn with boxes far wider than its advance", () => {
    const digit = (x: number): Partial<StructuredChar> => ({
      c: "1",
      rect: [x, 700, x + 15, 714],
      inlineRect: [x, 699, x + 15, 715],
      rotation: 0,
    });
    const number = [
      digit(100),
      { ...digit(102.2), lineBreakAfter: true, wordBreakAfter: true },
    ];

    expect(
      placed({ text: "11", pages: [whole(0, "11")] }, pagesOf(page(0, number))),
    ).toMatchObject({ via: "text", selected: { text: "11" } });
  });

  it("quotes an overprinted heading once", () => {
    const bold = (c: string, x: number): Partial<StructuredChar> => ({
      c,
      rect: [x, 700, x + 5, 708],
      inlineRect: [x, 699, x + 5, 709],
      rotation: 0,
    });
    const heading = [
      bold("A", 100),
      bold("A", 100.4),
      bold("B", 105),
      { ...bold("B", 105.4), lineBreakAfter: true, wordBreakAfter: true },
    ];
    const pages = pagesOf(page(0, heading));
    const selection = { text: "ABAB", pages: [whole(0, "ABAB")] };

    expect(placed(selection, pages)).toBeNull();
    expect(
      placed(
        {
          ...selection,
          pointer: { anchor: point(0, 99), head: point(0, 111), mode: "chars" },
        },
        pages,
      ),
    ).toMatchObject({
      via: "pointer",
      selected: { text: "AB", rects: [[100, 699, 110.4, 709]] },
      visible: {
        start: { pageIndex: 0, offset: 0 },
        end: { pageIndex: 0, offset: 4 },
      },
    });
  });

  it("recovers a selection whose accent the text layer orders before its letter, by the pointer", () => {
    const pages = pagesOf(page(0, line("x Uˆy and more words after it")));
    const layerText = "x ˆUy and more words after it";

    const found = placed(
      {
        text: "ˆUy",
        pages: [{ ...layer(0, layerText, "ˆUy"), rects: [] }],
        pointer: { anchor: point(0, 104), head: point(0, 124), mode: "chars" },
      },
      pages,
    );

    expect(found).toMatchObject({
      via: "pointer",
      selected: { text: "Uˆy" },
      visible: {
        start: { pageIndex: 0, offset: 2 },
        end: { pageIndex: 0, offset: 5 },
      },
    });
  });

  it("places a line whose text layer puts a glyph last that the page draws first, by its rectangles", () => {
    // A code listing's continuation arrow: drawn left of the line, last in the text layer.
    const pages = pagesOf(page(0, line("↪→answer questions.")));
    const layerText = "answer questions.↪→";

    const found = placed(
      {
        text: layerText,
        pages: [
          {
            ...layer(0, layerText, layerText),
            rects: [[98, 699, 200, 709]],
          },
        ],
      },
      pages,
    );

    expect(found).toMatchObject({
      via: "text",
      selected: { text: "↪→answer questions." },
    });
  });

  it("takes the mapped text over the pointer when the text maps", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    const found = placed(
      {
        text: "quick",
        pages: [layer(0, "the quick brown fox", "quick")],
        pointer: { anchor: point(0, 99), head: point(0, 200), mode: "chars" },
      },
      pages,
    );

    expect(found).toMatchObject({ via: "text", selected: { text: "quick" } });
  });

  it("selects the word under a double click", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    const found = placed(
      {
        text: "quiсk",
        pages: [layer(0, "the quiсk brown fox", "quiсk")],
        pointer: { anchor: point(0, 127), head: point(0, 127), mode: "words" },
      },
      pages,
    );

    expect(found).toMatchObject({
      via: "pointer",
      selected: { text: "quick" },
    });
  });

  it("selects the line under a triple click", () => {
    const pages = pagesOf(
      page(0, line("the quick"), line("brown fox", { y: 690 })),
    );

    const found = placed(
      {
        text: "brоwn fox",
        pages: [layer(0, "the quickbrоwn fox", "brоwn fox")],
        pointer: {
          anchor: point(0, 112, 694),
          head: point(0, 112, 694),
          mode: "lines",
        },
      },
      pages,
    );

    expect(found).toMatchObject({
      via: "pointer",
      selected: { text: "brown fox" },
    });
  });

  it("extends a Shift click from the anchor the selection kept", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    const found = placed(
      {
        text: "quiсk brown",
        pages: [layer(0, "the quiсk brown fox", "quiсk brown")],
        pointer: {
          anchor: { pageIndex: 0, offset: 3 },
          head: point(0, 174),
          mode: "chars",
        },
      },
      pages,
    );

    expect(found?.selected.text).toBe("quick brown");
  });

  it("maps the glyphs at a keyboard selection's ends onto whole characters", () => {
    const pages = pagesOf(page(0, line("the quick brown fox")));

    const found = placed(
      {
        text: "quiсk",
        pages: [layer(0, "the quiсk brown fox", "quiсk")],
        pointer: {
          anchor: { ...point(0, 122.5), glyph: "start" },
          head: { ...point(0, 142.5), glyph: "end" },
          mode: "chars",
        },
      },
      pages,
    );

    expect(found?.selected.text).toBe("quick");
  });

  it("runs a pointer drag across a page break onto the next page", () => {
    const pages = pagesOf(
      page(0, line("end of one")),
      page(1, line("start of two")),
    );

    const found = placed(
      {
        text: "оne\nstart",
        pages: [
          { ...layer(0, "end of оne", "оne"), end: null },
          { ...layer(1, "start of two", "start"), start: null },
        ],
        pointer: { anchor: point(0, 134), head: point(1, 124), mode: "chars" },
      },
      pages,
    );

    expect(found?.selected).toEqual({
      pageIndex: 0,
      rects: [[135, 699, 150, 709]],
      nextPageRects: [[100, 699, 125, 709]],
      text: "one start",
    });
  });

  it("places nothing for a pointer over a page without characters", () => {
    const pages = pagesOf(page(0));

    expect(
      placed(
        {
          text: "ghost",
          pages: [whole(0, "ghost")],
          pointer: { anchor: point(0, 99), head: point(0, 200), mode: "chars" },
        },
        pages,
      ),
    ).toBeNull();
  });
});

describe("a highlight's range dragged by one end", () => {
  const twoLines = pagesOf(
    page(0, line("the quick"), line("brown fox", { y: 690 })),
  );
  const quick = { pageIndex: 0, rects: [[120, 699, 145, 709]] as const };

  it("keeps one character when the end is dragged back past the start", () => {
    expect(
      adjustRange(
        {
          position: quick,
          end: "end",
          point: { pageIndex: 0, x: 110, y: 704 },
        },
        twoLines,
      ),
    ).toEqual({ pageIndex: 0, rects: [[120, 699, 125, 709]], text: "q" });
  });

  it("keeps one character when the start is dragged on past the end", () => {
    expect(
      adjustRange(
        {
          position: quick,
          end: "start",
          point: { pageIndex: 0, x: 150, y: 704 },
        },
        twoLines,
      ),
    ).toEqual({ pageIndex: 0, rects: [[140, 699, 145, 709]], text: "k" });
  });

  it("proposes the stored rects for a drag that lands on the same characters", () => {
    const stored = { pageIndex: 0, rects: [[119, 698, 146, 710]] as const };

    expect(
      adjustRange(
        {
          position: stored,
          end: "end",
          point: { pageIndex: 0, x: 144, y: 704 },
        },
        twoLines,
      ),
    ).toEqual({ pageIndex: 0, rects: [[119, 698, 146, 710]], text: "quick" });
  });

  it("places nothing for rects that cover no character's centre", () => {
    expect(
      adjustRange(
        {
          position: { pageIndex: 0, rects: [[300, 300, 310, 310]] },
          end: "end",
          point: { pageIndex: 0, x: 126, y: 694 },
        },
        twoLines,
      ),
    ).toBeNull();
  });

  it("refuses a point on a page other than the highlight's and the next", () => {
    expect(
      adjustRange(
        { position: quick, end: "end", point: { pageIndex: 2, x: 0, y: 0 } },
        twoLines,
      ),
    ).toBeNull();
  });

  it("extends the end one word onto the next line, quoting across the break", () => {
    expect(
      adjustRange(
        {
          position: quick,
          end: "end",
          point: { pageIndex: 0, x: 126, y: 694 },
        },
        twoLines,
      ),
    ).toEqual({
      pageIndex: 0,
      rects: [
        [120, 699, 145, 709],
        [100, 689, 125, 699],
      ],
      text: "quick brown",
    });
  });

  it("moves the start back one word, the end held", () => {
    expect(
      adjustRange(
        {
          position: quick,
          end: "start",
          point: { pageIndex: 0, x: 99, y: 704 },
        },
        twoLines,
      ),
    ).toEqual({
      pageIndex: 0,
      rects: [[100, 699, 145, 709]],
      text: "the quick",
    });
  });

  it("takes a character once the point passes its middle", () => {
    const at = (x: number) =>
      adjustRange(
        { position: quick, end: "end", point: { pageIndex: 0, x, y: 704 } },
        twoLines,
      )?.text;

    expect(at(131)).toBe("qu");
    expect(at(134)).toBe("qui");
  });

  it("measures the middle along the text's direction on turned text", () => {
    const turned = pagesOf(
      page(
        0,
        ["a", "b", "c"].map((c, index): Partial<StructuredChar> => ({
          c,
          rotation: 90,
          rect: [100, 100 + index * 5, 108, 105 + index * 5],
          inlineRect: [100, 100 + index * 5, 108, 105 + index * 5],
          lineBreakAfter: index === 2,
        })),
      ),
    );
    const a = { pageIndex: 0, rects: [[100, 100, 108, 105]] as const };
    const at = (y: number) =>
      adjustRange(
        { position: a, end: "end", point: { pageIndex: 0, x: 104, y } },
        turned,
      );

    expect(at(111)).toEqual({
      pageIndex: 0,
      rects: [[100, 100, 108, 110]],
      text: "ab",
    });
    expect(at(113)?.text).toBe("abc");
  });

  describe("over a page break", () => {
    const twoPages = pagesOf(
      page(0, line("end of one")),
      page(1, line("start of two")),
    );
    const ofOne = { pageIndex: 0, rects: [[120, 699, 150, 709]] as const };
    const spilled = {
      ...ofOne,
      nextPageRects: [[100, 699, 125, 709]] as const,
    };

    it("gains the next page's rects, the text joined by one space", () => {
      expect(
        adjustRange(
          {
            position: ofOne,
            end: "end",
            point: { pageIndex: 1, x: 126, y: 704 },
          },
          twoPages,
        ),
      ).toEqual({
        pageIndex: 0,
        rects: [[120, 699, 150, 709]],
        nextPageRects: [[100, 699, 125, 709]],
        text: "of one start",
      });
    });

    it("loses them when the end comes back onto the first page", () => {
      expect(
        adjustRange(
          {
            position: spilled,
            end: "end",
            point: { pageIndex: 0, x: 137, y: 704 },
          },
          twoPages,
        ),
      ).toEqual({ pageIndex: 0, rects: [[120, 699, 130, 709]], text: "of" });
    });

    it("stores no empty next-page rects for an end before the next page's first character", () => {
      expect(
        adjustRange(
          {
            position: ofOne,
            end: "end",
            point: { pageIndex: 1, x: 99, y: 704 },
          },
          twoPages,
        ),
      ).toEqual({
        pageIndex: 0,
        rects: [[120, 699, 150, 709]],
        text: "of one",
      });
    });

    it("moves the start while the end stays on the next page", () => {
      expect(
        adjustRange(
          {
            position: spilled,
            end: "start",
            point: { pageIndex: 0, x: 99, y: 704 },
          },
          twoPages,
        ),
      ).toEqual({
        pageIndex: 0,
        rects: [[100, 699, 150, 709]],
        nextPageRects: [[100, 699, 125, 709]],
        text: "end of one start",
      });
    });

    it("refuses a start dragged onto the next page, which would move the Annotation's page", () => {
      expect(
        adjustRange(
          {
            position: spilled,
            end: "start",
            point: { pageIndex: 1, x: 99, y: 704 },
          },
          twoPages,
        ),
      ).toBeNull();
    });
  });
});

describe("a highlight's range stepped by one end", () => {
  const threeLines = pagesOf(
    page(
      0,
      line("the quick"),
      line("brown fox", { y: 690 }),
      line("jumps over", { y: 680 }),
    ),
  );
  const quick = { pageIndex: 0, rects: [[120, 699, 145, 709]] as const };
  const q = { pageIndex: 0, rects: [[120, 699, 125, 709]] as const };

  it("refuses a step that would leave no character, from either end", () => {
    expect(
      adjustRange({ position: q, end: "end", step: "left" }, threeLines),
    ).toBeNull();
    expect(
      adjustRange({ position: q, end: "start", step: "right" }, threeLines),
    ).toBeNull();
  });

  it("refuses a step up that would carry the end above the start", () => {
    const brown = { pageIndex: 0, rects: [[100, 689, 125, 699]] as const };
    expect(
      adjustRange({ position: brown, end: "end", step: "up" }, threeLines),
    ).toBeNull();
  });

  it("refuses a start stepped back off the Annotation's page", () => {
    const the = { pageIndex: 0, rects: [[100, 699, 115, 709]] as const };
    expect(
      adjustRange({ position: the, end: "start", step: "left" }, threeLines),
    ).toBeNull();
  });

  it("moves the end one character right, across the line break", () => {
    expect(
      adjustRange({ position: quick, end: "end", step: "right" }, threeLines),
    ).toEqual({
      pageIndex: 0,
      rects: [
        [120, 699, 145, 709],
        [100, 689, 105, 699],
      ],
      text: "quick b",
    });
  });

  it("moves the end one character left", () => {
    expect(
      adjustRange({ position: quick, end: "end", step: "left" }, threeLines),
    ).toEqual({ pageIndex: 0, rects: [[120, 699, 140, 709]], text: "quic" });
  });

  it("moves the start one character left, the end held", () => {
    expect(
      adjustRange({ position: quick, end: "start", step: "left" }, threeLines),
    ).toEqual({
      pageIndex: 0,
      rects: [[110, 699, 145, 709]],
      text: "e quick",
    });
  });

  it("moves the end down to the closest offset on the next line", () => {
    const the = { pageIndex: 0, rects: [[100, 699, 115, 709]] as const };
    expect(
      adjustRange({ position: the, end: "end", step: "down" }, threeLines),
    ).toEqual({
      pageIndex: 0,
      rects: [
        [100, 699, 145, 709],
        [100, 689, 115, 699],
      ],
      text: "the quick bro",
    });
  });

  it("moves the end up to the closest offset on the previous line", () => {
    const toFox = {
      pageIndex: 0,
      rects: [
        [100, 699, 145, 709],
        [100, 689, 125, 699],
      ] as const,
    };
    expect(
      adjustRange({ position: toFox, end: "end", step: "up" }, threeLines),
    ).toEqual({ pageIndex: 0, rects: [[100, 699, 125, 709]], text: "the q" });
  });

  describe("over a page break", () => {
    const twoPages = pagesOf(
      page(0, line("end of one")),
      page(1, line("start of two")),
    );
    const ofOne = { pageIndex: 0, rects: [[120, 699, 150, 709]] as const };

    it("gains the next page's first character past the page's end", () => {
      expect(
        adjustRange({ position: ofOne, end: "end", step: "right" }, twoPages),
      ).toEqual({
        pageIndex: 0,
        rects: [[120, 699, 150, 709]],
        nextPageRects: [[100, 699, 105, 709]],
        text: "of one s",
      });
    });

    it("keeps a word whole when the line breaks at a page end", () => {
      const rects = [[100, 699, 110, 709]] as const;
      expect(
        annotatableText([
          { pageIndex: 0, rects, text: "The sedi", continuesWord: true },
          { pageIndex: 1, rects, text: "ment." },
        ])?.selected.text,
      ).toBe("The sediment.");
    });

    it("has no space between two pages of Chinese", () => {
      const chinese = pagesOf(page(0, line("河流")), page(1, line("水")));
      const position = { pageIndex: 0, rects: [[100, 699, 110, 709]] as const };
      expect(
        adjustRange({ position, end: "end", step: "right" }, chinese)?.text,
      ).toBe("河流水");
      expect(
        annotatableText(
          [0, 1].map((pageIndex) => {
            const { chars } = chinese.get(pageIndex)!;
            return { pageIndex, ...textRange(chars, 0, chars.length) };
          }),
        )?.selected.text,
      ).toBe("河流水");
    });

    it("loses the next page's rects when the end steps back onto the first page", () => {
      const spilled = {
        ...ofOne,
        nextPageRects: [[100, 699, 105, 709]] as const,
      };
      expect(
        adjustRange({ position: spilled, end: "end", step: "left" }, twoPages),
      ).toEqual({
        pageIndex: 0,
        rects: [[120, 699, 150, 709]],
        text: "of one",
      });
    });

    it("keeps out the table, page foot and page head that Zotero 11 left out", () => {
      const pages = pagesOf(
        page(
          0,
          line("end of one"),
          line("a table", { y: 690 }),
          line("goes on", { y: 680 }),
          line("12", { y: 50 }),
        ),
        page(1, line("Head", { y: 760 }), line("start of two")),
      );
      const position = {
        pageIndex: 0,
        rects: [
          [120, 699, 150, 709],
          [100, 679, 135, 689],
        ],
        nextPageRects: [[100, 699, 125, 709]],
      } as const;
      expect(
        adjustRange({ position, end: "end", step: "right" }, pages),
      ).toEqual({
        ...position,
        nextPageRects: [[100, 699, 135, 709]],
        text: "of one goes on start o",
      });
    });
  });
});

describe("the text rotation under a rect", () => {
  const turned = page(
    0,
    [0, 1, 2].map((index) => ({
      rect: [300, 100 + index * 5, 308, 105 + index * 5] as const,
      rotation: 90,
    })),
  ).chars;
  const upright = page(0, line("abc")).chars;

  it("is the rotation of the characters whose centres the rect covers", () => {
    expect(rectRotation([...upright, ...turned], [299, 99, 309, 116])).toBe(90);
    expect(rectRotation([...upright, ...turned], [99, 699, 116, 709])).toBe(0);
  });

  it("is upright over no character, and the greater rotation on a tie", () => {
    expect(rectRotation(turned, [0, 0, 10, 10])).toBe(0);
    const both = [upright[0]!, turned[0]!];
    expect(rectRotation(both, [100, 100, 310, 710])).toBe(90);
  });
});
