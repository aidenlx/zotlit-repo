import { describe, expect, it } from "vitest";

import { searchFold, searchRanges, streamSafe } from "./search-fold.ts";

const PAIRS = [
  ["cafe", "Café"],
  ["muller", "Müller"],
  ["lodz", "Łódź"],
  ["strasse", "Straße"],
  ["soren", "Søren"],
  ["oeuvre", "Œuvre"],
  ["istanbul", "İstanbul"],
  ["x2", "x²"],
  ["finance", "ﬁnance"],
  ["covid", "ｃｏｖｉｄ"],
  ["σισυφος", "ΣΊΣΥΦΟΣ"],
] as const;

describe("searchFold", () => {
  it.each(PAIRS)("finds %s in %s and %s in %s", (plain, accented) => {
    expect(searchFold(`Smith and ${accented}`)).toContain(searchFold(plain));
    expect(searchFold(`Smith and ${plain}`)).toContain(searchFold(accented));
  });

  it("keeps kana voicing and Hangul syllables whole", () => {
    expect(searchFold("ガラス")).toBe("ガラス");
    expect(searchFold("ｶﾞﾗｽ")).toBe("ガラス");
    expect(searchFold("한글")).toBe("한글");
    expect(searchFold("ガラス")).not.toContain(searchFold("カ"));
  });
});

describe("streamSafe", () => {
  const marks = (count: number) => "\u{301}".repeat(count);

  it("keeps a run of 30 combining marks", () => {
    expect(streamSafe(`a${marks(30)}b`)).toBe(`a${marks(30)}b`);
  });

  it("puts U+034F after each 30 combining marks in a longer run", () => {
    expect(streamSafe(`a${marks(61)}`)).toBe(
      `a${marks(30)}\u{34f}${marks(30)}\u{34f}${marks(1)}`,
    );
  });

  it("gives searchFold the letters of a text with a long run of marks", () => {
    expect(searchFold(`Cafe${marks(100_000)}`)).toBe("cafe");
  });
});

describe("searchRanges", () => {
  it.each([
    ["Café au lait", "cafe", [[0, 4]]],
    ["Cafe\u{301} au lait", "café", [[0, 5]]],
    ["Hans Müller", "MULLER", [[5, 11]]],
    [
      "Łódź and Lodz",
      "lodz",
      [
        [0, 4],
        [9, 13],
      ],
    ],
    [
      "Straße",
      "s",
      [
        [0, 1],
        [4, 5],
      ],
    ],
    ["Straße", "strasse", [[0, 6]]],
    ["Cœur", "oeu", [[1, 3]]],
    ["Cœur", "e", [[1, 2]]],
    [`x ${String.fromCodePoint(0x110d, 0xffc6)} y`, "\u{ca4c}", [[2, 4]]],
    ["x² + y²", "x2", [[0, 2]]],
    ["ΟΔΟΣ", "οδος", [[0, 4]]],
    ["no match", "cafe", []],
    ["any text", "", []],
  ] as const)(
    "marks the letters of %j that %j finds",
    (text, query, ranges) => {
      expect(searchRanges(text, query)).toEqual(ranges);
    },
  );
});
