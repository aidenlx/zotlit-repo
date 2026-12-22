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

  it.each([
    ["’‘‛‚′`ʼ＇", "'"],
    ["“”„‟＂", '"'],
    ["‐‑‒–—―−⁃⸺⸻־﹘﹣－", "-"],
    ["\u{ad}", ""],
  ] as const)("folds each of %s to %j", (marks, ascii) => {
    for (const mark of marks)
      expect(searchFold(`Don${mark}t`)).toBe(`don${ascii}t`);
  });

  it("gives a double prime two apostrophes and keeps the guillemets", () => {
    expect(searchFold("5″")).toBe("5''");
    expect(searchFold("«a» ‹b›")).toBe("«a» ‹b›");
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

  it("gives searchFold U+034F after each 30 marks that the fold keeps", () => {
    const accents = (count: number) => "\u{5a0}".repeat(count);
    expect(searchFold(`a${accents(61)}`)).toBe(
      `a${accents(30)}\u{34f}${accents(30)}\u{34f}${accents(1)}`,
    );
  });

  it("puts U+034F after each 30 code points that a normalization joins to the code point before them", () => {
    const joining = joiningCodePoints();
    expect(joining).toContain("\u{ff9e}");
    expect(joining).toContain("\u{16d67}");
    expect(
      joining.filter(
        (point) =>
          streamSafe(point.repeat(31)) !== `${point.repeat(30)}\u{34f}${point}`,
      ),
    ).toEqual([]);
  });
});

const CLASS_1_MARK = "\u{334}";
const CLASS_240_MARK = "\u{345}";

function isNonStarter(point: string): boolean {
  const beforeClass1 = `${point}${CLASS_1_MARK}`;
  const afterClass240 = `${CLASS_240_MARK}${point}`;
  return (
    beforeClass1.normalize("NFD") !== beforeClass1 ||
    afterClass240.normalize("NFD") !== afterClass240
  );
}

function joiningCodePoints(): string[] {
  const composesWithNext = new Set<string>();
  const composesWithPrevious = new Set<string>();
  const joining = new Set<string>();
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const point = String.fromCodePoint(code);
    const [decomposedFirst] = point.normalize("NFKD");
    if (decomposedFirst !== undefined && isNonStarter(decomposedFirst))
      joining.add(point);
    const parts = Array.from(point.normalize("NFD"));
    if (parts.length < 2 || parts.join("").normalize("NFC") !== point) continue;
    composesWithNext.add(parts.slice(0, -1).join("").normalize("NFC"));
    composesWithPrevious.add(parts.at(-1)!);
  }
  for (const point of composesWithNext)
    if (composesWithPrevious.has(point)) joining.add(point);
  return [...joining];
}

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
    ["We don’t know", "don't", [[3, 8]]],
    ["a self–report", "self-report", [[2, 13]]],
    ["inter\u{ad}national", "international", [[0, 14]]],
    ["inter\u{ad}national", "national", [[6, 14]]],
    ["5″ wide", "5''", [[0, 2]]],
    ["no match", "cafe", []],
    ["any text", "", []],
  ] as const)(
    "marks the letters of %j that %j finds",
    (text, query, ranges) => {
      expect(searchRanges(text, query)).toEqual(ranges);
    },
  );
});
