import type { StructuredChar } from "#chars.ts";
import type { WordCutter } from "#pointing.ts";
import { describe, expect, it } from "vitest";

import { isVertical, textColumns } from "#columns.ts";
import * as pointing from "#pointing.ts";
import { endWithBrackets, offsetBeside, wordAt } from "#pointing.ts";

type Ending = "line" | "paragraph" | "hyphen";

function line(
  text: string,
  {
    x = 0,
    y = 0,
    ending = "line",
  }: { x?: number; y?: number; ending?: Ending } = {},
): StructuredChar[] {
  const chars: Partial<StructuredChar>[] = [];
  let at = x;
  for (const c of text) {
    if (c === " ")
      Object.assign(chars.at(-1)!, { spaceAfter: true, wordBreakAfter: true });
    else {
      if (".,()".includes(c) && chars.length > 0)
        chars.at(-1)!.wordBreakAfter = true;
      chars.push({
        c,
        rect: [at, y + 1, at + 5, y + 9],
        inlineRect: [at, y, at + 5, y + 10],
        rotation: 0,
        wordBreakAfter: ".,()".includes(c),
      });
    }
    at += 5;
  }
  Object.assign(chars.at(-1)!, {
    lineBreakAfter: true,
    wordBreakAfter: true,
    paragraphBreakAfter: ending === "paragraph",
    ignorable: ending === "hyphen",
  });
  return chars as StructuredChar[];
}

const turned = (chars: StructuredChar[]): StructuredChar[] =>
  chars.map((char) => ({
    ...char,
    rotation: 90,
    rect: [-char.rect[3], char.rect[0], -char.rect[1], char.rect[2]],
    inlineRect: [
      -char.inlineRect[3],
      char.inlineRect[0],
      -char.inlineRect[1],
      char.inlineRect[2],
    ],
  }));

const word = (chars: StructuredChar[], index: number) => {
  const { from, to } = wordAt(chars, index);
  return chars
    .slice(from, to)
    .filter(({ ignorable }) => !ignorable)
    .map(({ c }) => c)
    .join("");
};

const nearestChar = (
  chars: StructuredChar[],
  point: { x: number; y: number },
  touched?: number,
) =>
  pointing.nearestChar(
    textColumns(chars),
    point,
    touched === undefined
      ? undefined
      : { vertical: isVertical(chars[touched]!), touched },
  )!;

describe("a finger on or between two lines", () => {
  const page = [
    ...line("a short line", { y: 100 }),
    ...line("the line below it is much longer", { y: 80 }),
  ];

  it("gives a word of one of the two lines from between them", () => {
    const { index } = nearestChar(page, { x: 12, y: 95 });
    expect(["short", "the"]).toContain(word(page, index));
  });

  it("gives the word that runs up beside a figure inside the column", () => {
    const figure = [
      ...line("a line over the figure", { y: 200 }),
      ...turned(line("survival of patients", { y: -60 })),
      ...line("a line below the figure", { y: -20 }),
    ];
    const { index } = nearestChar(figure, { x: 55, y: 72 });
    expect(word(figure, index)).toBe("patients");
  });

  it("gives the word of the nearer line where the boxes of two tight lines overlap", () => {
    const tight = [...line("above", { y: 106 }), ...line("below", { y: 100 })];
    const at = (y: number) =>
      word(tight, nearestChar(tight, { x: 12, y }).index);
    expect(at(108.5)).toBe("above");
    expect(at(107.5)).toBe("below");
  });

  it("changes sides at the middle of the character", () => {
    expect(offsetBeside(page, 0, { x: 2, y: 105 })).toBe(0);
    expect(offsetBeside(page, 0, { x: 3, y: 105 })).toBe(1);
  });
});

describe("a finger that moves an end", () => {
  const title = line("a title over the two columns of the page", { y: 130 });
  const left = [
    ...line("the first long line is here", { y: 100 }),
    ...line("its end.", { y: 88 }),
    ...line("1. the second item is long", { x: 15, y: 76 }),
    ...line("has an end.", { x: 30, y: 64 }),
    ...line("the last long line of it", { y: 52 }),
  ];
  const right = [
    ...line("right column", { x: 150, y: 106 }),
    ...line("with a line", { x: 150, y: 94 }),
    ...line("and one more", { x: 150, y: 82 }),
  ];
  const page = [...title, ...left, ...right];

  const lineUpToFinger = (
    chars: StructuredChar[],
    point: { x: number; y: number },
    heldText?: string,
  ) => {
    const text = chars.map(({ c }) => c).join("");
    const held =
      heldText === undefined
        ? undefined
        : text.indexOf(heldText.replaceAll(" ", ""));
    const { index } = nearestChar(chars, point, held);
    const offset = offsetBeside(chars, index, point);
    let start = Math.min(index, offset);
    while (start > 0 && !chars[start - 1]!.lineBreakAfter) start--;
    return chars
      .slice(start, offset)
      .map(({ c, spaceAfter }) => c + (spaceAfter ? " " : ""))
      .join("")
      .trim();
  };

  describe.each([
    { name: "a page", chars: page, at: (x: number, y: number) => ({ x, y }) },
    {
      name: "a page with text that runs up",
      chars: turned(page),
      at: (x: number, y: number) => ({ x: -y, y: x }),
    },
  ])("on $name", ({ chars, at }) => {
    it.each([2, 10, 20, 50, 90])(
      "keeps the last short line of a paragraph when it goes %d pt past its end",
      (past) => {
        for (const from of ["first long", "its end", "second item"])
          expect(lineUpToFinger(chars, at(40 + past, 94), from)).toBe(
            "its end.",
          );
      },
    );

    it("keeps the line of a list item before its start and after its end", () => {
      expect(lineUpToFinger(chars, at(2, 69), "has an end")).toBe("");
      expect(lineUpToFinger(chars, at(130, 69), "has an end")).toBe(
        "has an end.",
      );
    });

    it("takes the nearer line from between a short and a long line", () => {
      expect(lineUpToFinger(chars, at(100, 98.2), "its end")).toBe("its end.");
      expect(lineUpToFinger(chars, at(100, 99.8), "its end")).toBe(
        "the first long line",
      );
    });

    it("stays in its column in the gutter, and leaves it at the text of the other column", () => {
      expect(lineUpToFinger(chars, at(146, 104), "first long")).toBe(
        "the first long line is here",
      );
      expect(lineUpToFinger(chars, at(146, 93), "first long")).toBe("its end.");
      expect(lineUpToFinger(chars, at(151, 99), "first long")).toBe("");
      expect(lineUpToFinger(chars, at(178, 99), "first long")).toBe("with a");
      expect(lineUpToFinger(chars, at(178, 93.5), "with a")).toBe("with a");
    });

    it("keeps the start of its line when it goes on into the blank part of the other column", () => {
      expect(lineUpToFinger(chars, at(100, 97), "with a line")).toBe("");
      expect(lineUpToFinger(chars, at(30, 97), "with a line")).toBe("its en");
    });

    it("goes from a title over both columns to the column under the finger", () => {
      expect(lineUpToFinger(chars, at(120, 96.5), "a title")).toBe("its end.");
      expect(lineUpToFinger(chars, at(178, 99), "a title")).toBe("with a");
      expect(lineUpToFinger(chars, at(210, 134), "its end")).toBe(
        "a title over the two columns of the page",
      );
    });
  });

  it("keeps the line when a superscript or a tall sign stands on it", () => {
    const short = line("the end 2", { y: 88 });
    Object.assign(short.at(-1)!, { rect: [40, 94, 43, 99] });
    const tall = line("a sum that is much longer", { y: 76 });
    Object.assign(tall[1]!, { rect: [10, 70, 15, 94] });
    for (const char of tall)
      char.inlineRect = [char.rect[0], 70, char.rect[2], 94];
    const text = [
      ...line("a long line above it", { y: 100 }),
      ...short,
      ...tall,
    ];
    expect(lineUpToFinger(text, { x: 90, y: 92 })).toBe("the end 2");
  });

  it("keeps the start of a later line of a numbered reference when it goes a little past it", () => {
    const references = [
      ...line("[1]", { y: 100 }),
      ...line("Author A. The title of a work", { x: 25, y: 100 }),
      ...line("that goes on in a second line", { x: 25, y: 88 }),
      ...line("and in a third.", { x: 25, y: 76 }),
      ...line("[2]", { y: 64 }),
      ...line("Author B. The title of another", { x: 25, y: 64 }),
    ];
    const at = (x: number, y: number, held: string) =>
      lineUpToFinger(references, { x, y }, held);
    for (const x of [7, 13, 19]) {
      expect(at(x, 93, "that goes")).toBe("");
      expect(at(x, 81, "and in")).toBe("");
    }
    expect(at(13, 69, "Author B")).toBe("[2]");
  });

  it("keeps its line when it goes past the end onto a notice that runs up the margin", () => {
    const text = [
      ...line("a line beside the notice", { y: 100 }),
      ...line("and the line below it", { y: 88 }),
      ...turned(line("published as open access", { y: -130 })),
    ];
    expect(lineUpToFinger(text, { x: 125, y: 93 }, "and the")).toBe(
      "and the line below it",
    );
  });

  it("takes the character under it in the denominator of a fraction that comes as one line", () => {
    const fraction = [
      ...line("x1+x2", { y: 12 }),
      ...line("norm", { y: 0 }),
    ].map((char, at, all) => ({
      ...char,
      inlineRect: [char.rect[0], 0, char.rect[2], 22],
      lineBreakAfter: at === all.length - 1,
    })) as StructuredChar[];
    const { index } = nearestChar(fraction, { x: 12, y: 5 }, 1);
    expect(fraction[index]!.c).toBe("r");
  });

  it("goes to the end of a printed formula row that comes as two lines", () => {
    const text = [
      ...line("the value is", { y: 100 }),
      ...line("x = 3 here", { x: 57, y: 101.5 }),
    ];
    expect(lineUpToFinger(text, { x: 115, y: 105 }, "the value")).toBe(
      "x = 3 here",
    );
  });

  it("keeps the short last line of a Chinese paragraph", () => {
    const text = [
      ...line("研究人员在手机上阅读论文并选择", { y: 12 }),
      ...line("文字。"),
      ...line("下一段的第一行比上一行长很多", { x: 10, y: -12 }),
    ];
    expect(lineUpToFinger(text, { x: 60, y: 5 }, "文字")).toBe("文字。");
  });
});

describe("the word under a finger", () => {
  it("leaves out the punctuation around it, also when the finger is on the mark", () => {
    const text = line("see (the “fox”, today).");
    expect(word(text, 5)).toBe("the");
    expect(word(text, 8)).toBe("fox");
    expect(word(text, 11)).toBe("fox");
    expect(word(text, 3)).toBe("the");
    expect(word(text, text.length - 1)).toBe("today");
  });

  it("keeps a compound with hyphens whole", () => {
    expect(word(line("the SARS-CoV-2 virus"), 5)).toBe("SARS-CoV-2");
  });

  it("goes over a line end that divides it", () => {
    const text = [
      ...line("the compu-", { y: 12, ending: "hyphen" }),
      ...line("tational work"),
    ];
    expect(word(text, 4)).toBe("computational");
    expect(word(text, text.length - 6)).toBe("computational");
  });

  it("stops at the end of a line that divides no word", () => {
    const text = [...line("the end", { y: 12 }), ...line("of it")];
    expect(word(text, 4)).toBe("end");
  });

  it.each([
    {
      language: "Chinese",
      text: "我们研究机器学习方法",
      at: 4,
      wanted: "机器",
    },
    { language: "Japanese", text: "東京都で研究を行う", at: 4, wanted: "研究" },
    { language: "Korean", text: "한국어 문장", at: 1, wanted: "한국어" },
    { language: "Thai", text: "ภาษาไทยง่าย", at: 5, wanted: "ไทย" },
  ])("is a dictionary word in $language", ({ text, at, wanted }) => {
    expect(word(line(text), at)).toBe(wanted);
  });

  it("comes from the given cutter for Han text only, and from the platform while the cutter is not loaded", () => {
    const cutInFours = (text: string) => text.match(/.{1,4}/gu)!;
    const notLoaded = () => {
      throw new Error("jieba not loaded");
    };
    const cut = (text: string, at: number, cutter: WordCutter) => {
      const { from, to } = wordAt(line(text), at, cutter);
      return text.slice(from, to);
    };
    expect(cut("我们研究机器学习方法", 4, cutInFours)).toBe("机器学习");
    expect(cut("我们研究机器学习方法", 4, notLoaded)).toBe("机器");
    expect(cut("東京都で研究を行う", 4, cutInFours)).toBe("研究");
    expect(cut("한국어문장", 1, cutInFours)).toBe(
      cut("한국어문장", 1, notLoaded),
    );
  });

  it("goes over a line end inside a Chinese word", () => {
    const text = [...line("我们研", { y: 12 }), ...line("究方法")];
    expect(word(text, 2)).toBe("研究");
    expect(word(text, 3)).toBe("研究");
  });

  it("goes over a line end after the long vowel mark of a Japanese word", () => {
    const text = [...line("コンピュー", { y: 12 }), ...line("ター")];
    expect(word(text, 0)).toBe("コンピューター");
  });
});

describe("the end of a range of words", () => {
  const range = (text: string, first: string, last: string) => {
    const chars = line(text);
    const plain = chars.map(({ c }) => c).join("");
    const from = plain.indexOf(first);
    const to = plain.indexOf(last, from) + last.length;
    return plain.slice(from, endWithBrackets(chars, { from, to }));
  };

  it.each([
    { text: "the body {p, q} is", last: "q", wanted: "body{p,q}" },
    { text: "body：文献（图2）。", last: "2", wanted: "body：文献（图2）" },
    { text: "body：文献【16】。", last: "16", wanted: "body：文献【16】" },
    { text: "body：文献（图2)。", last: "2", wanted: "body：文献（图2)" },
  ])("takes the bracket that closes $wanted", ({ text, last, wanted }) => {
    expect(range(text, "body", last)).toBe(wanted);
  });

  it("goes over the marks between the last word and its closing bracket", () => {
    expect(range("the [Ca2+] rise", "[", "Ca2")).toBe("[Ca2+]");
  });

  it("takes each closing bracket of the range, and no other", () => {
    const text = "see (Smith [16]) there";
    expect(range(text, "see", "16")).toBe("see(Smith[16])");
    expect(range(text, "Smith", "16")).toBe("Smith[16]");
    expect(range(text, "16", "16")).toBe("16");
  });

  it("leaves a bracket out when the range closes its own", () => {
    expect(range("a (CP) or b) none", "a", "b")).toBe("a(CP)orb");
  });
});
