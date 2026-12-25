import { describe, expect, it } from "vitest";

import { lineJoin } from "./text-norm.ts";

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
