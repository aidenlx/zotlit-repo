import type { StructuredChar } from "#chars.ts";
import { describe, expect, it } from "vitest";

import { nearestChar, offsetBeside, wordAt } from "#pointing.ts";

type Ending = "line" | "paragraph" | "hyphen";

/** One line of 5 by 8 unit characters, 10 units high as a line. A space takes 5 units. */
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

/** The same page turned a quarter, so its lines run up. */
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

describe("the character under a finger", () => {
  const above = line("a short line", { y: 100 });
  const below = line("the line below it is much longer", { y: 80 });
  const page = [...above, ...below];

  it.each([
    { name: "a page", chars: page, at: (x: number, y: number) => ({ x, y }) },
    {
      name: "text that runs up",
      chars: turned(page),
      at: (x: number, y: number) => ({ x: -y, y: x }),
    },
  ])(
    "is on the line of a finger that went past its end, on $name",
    ({ chars, at }) => {
      const nearest = nearestChar(chars, at(90, 101))!;
      expect(nearest.index).toBe(above.length - 1);
      expect(nearest.distance).toBe(30);
      expect(offsetBeside(chars, nearest.index, at(90, 101))).toBe(
        above.length,
      );
    },
  );

  it("is on one of the two lines when the finger is between them", () => {
    const { index } = nearestChar(page, { x: 12, y: 95 })!;
    expect(["short", "the"]).toContain(word(page, index));
  });

  it("changes sides at the middle of the character", () => {
    expect(offsetBeside(page, 0, { x: 2, y: 105 })).toBe(0);
    expect(offsetBeside(page, 0, { x: 3, y: 105 })).toBe(1);
  });
});

describe("an end that moves near two columns", () => {
  const left = [
    ...line("left one end", { y: 100 }),
    ...line("left two", { y: 88 }),
  ];
  const right = line("right one", { x: 100, y: 100 });
  const page = [...left, ...right];
  const lastOfLineOne = 9;

  it("stays in its column while the finger is in the gutter", () => {
    const gutter = { x: 96, y: 104 };
    expect(nearestChar(page, gutter)!.index).toBe(left.length);
    expect(nearestChar(page, gutter, lastOfLineOne)!.index).toBe(lastOfLineOne);
  });

  it("goes to the other column when the finger is on its text", () => {
    const { index } = nearestChar(page, { x: 101, y: 104 }, lastOfLineOne)!;
    expect(index).toBe(left.length);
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
  ])("is a dictionary word in $language", ({ text, at, wanted }) => {
    expect(word(line(text), at)).toBe(wanted);
  });

  it("goes over a line end inside a Chinese word", () => {
    const text = [...line("我们研", { y: 12 }), ...line("究方法")];
    expect(word(text, 2)).toBe("研究");
    expect(word(text, 3)).toBe("研究");
  });
});
