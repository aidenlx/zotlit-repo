import { describe, expect, it } from "vitest";

import { exactRanges, mergedRanges, tokenSpans } from "./unit-marks.ts";

describe("the part of a range that an exact term accepts", () => {
  it("keeps a range whose tokens, joined, are the tokens of the term, joined", () => {
    const tokens = [
      ["self", 0, 4],
      ["attention", 5, 14],
    ] as const;

    expect(
      exactRanges(
        { range: [10, 24], text: "self-attention", tokens },
        "selfattention",
      ),
    ).toEqual([[10, 24]]);
  });

  it("drops a range of a longer word", () => {
    expect(
      exactRanges(
        { range: [3, 8], text: "drawn", tokens: [["drawn", 0, 5]] },
        "draw",
      ),
    ).toEqual([]);
  });

  it("keeps each run of tokens that joins to the term, with byte offsets turned into UTF-16 offsets", () => {
    const tokens = [
      ["注", 0, 3],
      ["意", 3, 6],
      ["注", 6, 9],
      ["意", 9, 12],
    ] as const;

    expect(
      exactRanges({ range: [5, 9], text: "注意注意", tokens }, "注意"),
    ).toEqual([
      [5, 7],
      [7, 9],
    ]);
  });

  it("counts a character outside the Basic Multilingual Plane as two UTF-16 units", () => {
    const tokens = [
      ["𠀀", 0, 4],
      ["𠀁", 4, 8],
      ["𠀀", 8, 12],
    ] as const;

    expect(
      exactRanges({ range: [3, 9], text: "𠀀𠀁𠀀", tokens }, "𠀁𠀀"),
    ).toEqual([[5, 9]]);
  });
});

describe("the ranges of a field", () => {
  it("puts the ranges in order and joins two that overlap or touch", () => {
    expect(
      mergedRanges([
        [8, 13],
        [0, 7],
        [5, 9],
        [13, 15],
      ]),
    ).toEqual([[0, 15]]);
  });
});

describe("the spans of a text around its ranges, at token boundaries", () => {
  it("cuts at a space and before a Han letter, and keeps a hyphenated word and a tag with a space whole", () => {
    const tagged = 'x <span class="nocase">Lévi</span>-Strauss y';
    expect({
      hyphen: tokenSpans("the self-attention heads", [[9, 18]]),
      twoInOneWord: tokenSpans("the self-attention heads", [
        [4, 8],
        [9, 18],
      ]),
      tag: tokenSpans(tagged, [[tagged.indexOf("Strauss"), tagged.length - 2]]),
      han: tokenSpans("研究方法の歴史", [[5, 7]]),
      rareHan: tokenSpans("学𠮷野家の話", [[1, 5]]),
      longVowel: tokenSpans("サーバー", [[1, 2]]),
      thai: tokenSpans("ภาษาไทย", [[4, 7]]),
    }).toEqual({
      hyphen: [[4, 18]],
      twoInOneWord: [[4, 18]],
      tag: [[2, tagged.length - 2]],
      han: [[5, 7]],
      rareHan: [[1, 5]],
      longVowel: [[1, 2]],
      thai: [[4, 7]],
    });
  });
});
