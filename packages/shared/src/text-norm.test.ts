import { describe, expect, it } from "vitest";

import {
  foldVariants,
  KEY_GAP,
  lineJoin,
  matchKey,
  normalizeRun,
} from "./text-norm.ts";

describe("a line end", () => {
  it.for([
    ["Chinese", "河流", "水"],
    ["Japanese", "川の", "ながれ"],
    ["a Japanese long vowel mark", "コンピュー", "ター"],
    ["a kana with its sound mark apart", "か\u{3099}", "き"],
    ["a Chinese character with a variation selector", "葛\u{e0100}", "城"],
    ["a rare Chinese character", "𠮷", "𠮷"],
    ["a Japanese comma", "川と、", "水"],
    ["a Chinese full stop and an English word", "河流。", "River"],
  ] as const)("has no space in %s", ([, before, after]) => {
    expect(lineJoin(before, after)).toBe("");
  });

  it.for(Array.from("、。，；：？！（）“”《》,;:?!()"))(
    "has no space between %s and a Chinese letter",
    (mark) => {
      expect(lineJoin("河流", `${mark}水`)).toBe("");
      expect(lineJoin(`水${mark}`, "河")).toBe("");
    },
  );

  it.for([
    ["English", "the river", "bank"],
    ["Korean", "강과", "물"],
    ["Korean in parts", "강과".normalize("NFD"), "물".normalize("NFD")],
    ["Korean and a Japanese bracket", "강은", "「물」"],
    ["a Japanese bracket and Korean", "「물」", "과"],
    ["Chinese and an English word", "河流", "River"],
    ["an English word and Chinese", "River", "河流"],
    ["a comma and an English word", "河流,", "River"],
    ["a dot of a formula", "r ·", "· s"],
    ["a bracket of a formula", "〈a〉", "b"],
  ] as const)("is a space in %s", ([, before, after]) => {
    expect(lineJoin(before, after)).toBe(" ");
  });
});

describe("the normal form of a text", () => {
  it.for([
    ["a kana with its sound mark apart", "xカ\u{3099}y", "xガy", [0, 1, 3]],
    [
      "a Korean syllable in parts",
      "x\u{1112}\u{1161}\u{11ab}y",
      "x한y",
      [0, 1, 4],
    ],
    ["a letter and its accent", "xe\u{301}y", "xéy", [0, 1, 3]],
    ["a ligature", "xﬁy", "xfiy", [0, 1, 1, 2]],
    ["a letter of two units before", "𠮷ﬁ", "𠮷fi", [0, 1, 2, 2]],
    ["nothing to change", "x y", "x y", [0, 1, 2]],
  ] as const)(
    "tells the source of each unit of %s",
    ([, source, text, start]) => {
      const normal = normalizeRun(source, "NFKC");
      expect(normal.text).toBe(text);
      expect([...normal.sourceStart]).toEqual(start);
      expect(normal.sourceEnd.at(-1)).toBe(source.length);
    },
  );

  it("keeps a compatibility character in NFC", () => {
    expect(normalizeRun("ﬁ Ａ", "NFC").text).toBe("ﬁ Ａ");
  });
});

describe("the match key", () => {
  const keyOf = (text: string) => foldVariants(matchKey(text).text);

  it.for([
    ["a hyphen at a line end", "environ-\nment", "environment"],
    ["a line end", "river\nbank", "river bank"],
    ["a full-width letter", "ＡＢＣ１", "ABC1"],
    ["a kana and its sound mark apart", "カ\u{3099}ラス", "ガラス"],
    ["Traditional Chinese", "資訊檢索與數據", "资讯检索与数据"],
    ["a variant of a character", "羣眾", "群众"],
    ["a capital letter", "ΟΔΟΣ", "οδος"],
  ] as const)("is one key for %s", ([, one, other]) => {
    expect(keyOf(one)).toBe(keyOf(other));
  });

  it.for([
    ["ガラス", "カラス"],
    ["ガラス".normalize("NFD"), "カラス"],
    ["パン", "ハン"],
    ["パン".normalize("NFD"), "ハン"],
    ["1.0", "10"],
    ["p < 0.05", "p > 0.05"],
    ["résumé", "resume"],
  ] as const)("tells %s from %s", ([one, other]) => {
    expect(keyOf(one)).not.toBe(keyOf(other));
  });

  it("does not change the text for the case and the script", () => {
    expect(matchKey("The 資訊").text).toBe("The資訊");
  });

  it.for([
    ["10", 0],
    ["a 10", KEY_GAP.space],
    ["−10", KEY_GAP.hyphen | KEY_GAP.minus],
    ["a −10", KEY_GAP.hyphen | KEY_GAP.minus | KEY_GAP.spaceBeforeHyphen],
    ["a -10", KEY_GAP.hyphen | KEY_GAP.spaceBeforeHyphen],
    ["SARS-\n10", KEY_GAP.hyphen | KEY_GAP.lineEndHyphen],
    ["9-\n10", KEY_GAP.hyphen],
  ] as const)("keeps what is before the number in %j", ([text, gap]) => {
    const key = matchKey(text);
    expect(key.gaps[key.text.indexOf("10")]).toBe(gap);
  });

  it("gives the source of a unit after a gap", () => {
    const { text, sourceStart, sourceEnd } = matchKey("ab-\ncd");
    const at = text.indexOf("c");
    expect([sourceStart[at], sourceEnd[at]]).toEqual([4, 5]);
  });
});
