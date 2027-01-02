import { expect, it } from "vitest";

import { sentenceIssue } from "./sentence.ts";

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
