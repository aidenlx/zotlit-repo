import { describe, expect, it } from "vitest";

import { searchFold, searchRanges, streamSafe } from "./search-fold.ts";

const PAIRS = [
  ["cafe", "Café"],
  ["lodz", "Łódź"],
  ["strasse", "Straße"],
  ["oeuvre", "Œuvre"],
  ["istanbul", "İstanbul"],
  ["finance", "ﬁnance"],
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

  it.each([
    ["数据", "數據"],
    ["台湾", "臺灣"],
  ] as const)("finds %s and %s with each other", (simplified, traditional) => {
    expect(searchFold(`大${traditional}中心`)).toContain(
      searchFold(simplified),
    );
    expect(searchFold(`大${simplified}中心`)).toContain(
      searchFold(traditional),
    );
  });

  it.each(["峠込働円経気", "ガラスのコップ", "한국어 데이터"])(
    "keeps %s, which has no Chinese variant",
    (text) => {
      expect(searchFold(text)).toBe(text);
    },
  );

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
    ["Cafe\u{301} au lait", "café", [[0, 5]]],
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
    ["Cœur", "oeu", [[1, 3]]],
    ["inter\u{ad}national", "national", [[6, 14]]],
    ["5″ wide", "5''", [[0, 2]]],
    [
      "大數據與Café數據",
      "数据",
      [
        [1, 3],
        [8, 10],
      ],
    ],
    ["在台湾的研究", "臺灣", [[1, 3]]],
    ["any text", "", []],
  ] as const)(
    "marks the letters of %j that %j finds",
    (text, query, ranges) => {
      expect(searchRanges(text, query)).toEqual(ranges);
    },
  );
});
