import { expect, it } from "vitest";

import { sentenceIssue, sentenceUnder } from "./sentence.ts";

function page(text: string) {
  return Array.from(text, (c, offset) => {
    const rect = [offset * 5, 700, offset * 5 + 5, 708] as const;
    return {
      c,
      u: c,
      offset,
      rect,
      inlineRect: rect,
      baseline: 700,
      fontName: "Times",
      fontSize: 8,
      rotation: 0,
      clipped: false,
    };
  });
}

it("takes a word after a cited initial inside Chinese prose", () => {
  const chars = page("研究开始。作者吴某与 Smith C.认为结果可靠。研究结束。");
  expect(
    sentenceUnder(
      0,
      chars.findIndex(({ c }) => c === "果"),
      (index) => (index === 0 ? chars : null),
    ).by,
  ).toBe("word");
});

it("accepts an unambiguous join but leaves a percentage at the same break to the reader", () => {
  for (const [ending, by] of [
    ["half.", "sentence"],
    ["50%.", "word"],
  ] as const) {
    const pages = [page("The rate rose by"), page(ending)];
    const read = (at: number) => pages[at] ?? null;
    expect(sentenceUnder(0, 0, read).by).toBe(by);
    expect(sentenceUnder(1, 0, read).by).toBe(by);
  }
});

it.each([
  ["spacing", "Theselettersruntogetherwithoutspaces."],
  ["unreadable", "A broken \u{fffd} glyph."],
  ["formula", "E = mc²"],
  ["table", "Baseline 0.12 0.45 0.67"],
  ["long", `${"word ".repeat(120)}a`],
] as const)("falls back to a word for %s", (issue, text) => {
  expect(
    sentenceIssue(Array.from(text, (c) => ({ c, fontName: "Times" }))),
  ).toBe(issue);
});

it.each([
  "This is a sentence containing a variable x = 1.",
  "这个句子没有空格，但标点可以区分句子。",
])("keeps the sentence %s", (text) => {
  expect(
    sentenceIssue(Array.from(text, (c) => ({ c, fontName: "Times" }))),
  ).toBeNull();
});

it("leaves the invisible transcription of a scan to word selection", () => {
  expect(sentenceIssue([{ c: "A", fontName: "Times", renderingMode: 3 }])).toBe(
    "scan",
  );
});
