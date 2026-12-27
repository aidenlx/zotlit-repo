import { expect, it } from "vitest";

import { isGarbled } from "./page-quality.ts";

it.each([
  {
    what: "a heading in the glyph numbers of its font",
    lines: ["分析の手順を次の図に示す。", "อᖃለ৩ᔭढੳ ᅓ"],
    garbled: true,
  },
  {
    what: "words of two languages in a sentence with no spaces",
    lines: ["索引ではالكتابとספריםとหนังสือを同じ語として扱う。"],
    garbled: false,
  },
  {
    what: "a sentence that compares two letters",
    lines: ["アラビア文字のبとヘブライ文字のבは同じ音を表す。"],
    garbled: false,
  },
])("tells garbled text from $what: $garbled", ({ lines, garbled }) => {
  expect(isGarbled(lines)).toBe(garbled);
});
