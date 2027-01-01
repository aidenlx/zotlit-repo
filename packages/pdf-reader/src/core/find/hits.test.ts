import type { Hit } from "#/core/find/hits.ts";
import type { PageText } from "#/core/find/page-text.ts";
import { expect, it } from "vitest";

import {
  excerptOf,
  firstWords,
  hitAt,
  hitsOf,
  sentencesWithAll,
  stepFrom,
} from "#/core/find/hits.ts";
import { offsetUnder } from "#/core/find/page-text.ts";
import { hitsOfWord, pageOf } from "#test/find-pages.ts";

const shown = (
  pages: readonly PageText[],
  hit: Hit,
  sentence = false,
): string =>
  excerptOf((pageIndex) => pages[pageIndex], hit, { sentence })
    .map(({ text, isHit }) => (isHit ? `[${text}]` : text))
    .join("");

const PAGES = [
  pageOf("A fox ran past the mill.", "Then a second fox came."),
  pageOf("No animal is on this page."),
  pageOf("The third fox slept.", "The fourth fox did not."),
];

it("steps from the hit that the person pressed to the next one", () => {
  const hits = hitsOfWord(PAGES, "fox");
  const from = { at: 2, inView: () => ({ pageIndex: 0, start: 0 }) };
  const next = stepFrom(hits, 1, { ...from, settled: true });
  expect(next).toBe(3);
  expect(hitAt(hits, next!).match).toEqual({ pageIndex: 2, matchIndex: 1 });
  expect(stepFrom(hits, -1, { ...from, settled: true })).toBe(1);
});

it("starts at the text in view, and goes round only when the whole paper is read", () => {
  const hits = hitsOfWord(PAGES, "fox");
  const inView = () => ({ pageIndex: 0, start: 24 });
  expect(stepFrom(hits, 1, { at: null, inView, settled: true })).toBe(1);
  expect(stepFrom(hits, -1, { at: null, inView, settled: true })).toBe(0);
  expect(stepFrom(hits, 1, { at: 3, inView, settled: true })).toBe(0);
  expect(stepFrom(hits, 1, { at: 3, inView, settled: false })).toBeNull();
  expect(
    stepFrom(hitsOf([]), 1, { at: null, inView, settled: true }),
  ).toBeNull();
});

it("starts on the next page when only the bottom margin of a page is in view", () => {
  const start = offsetUnder(PAGES[0]!, 0);
  expect(
    stepFrom(hitsOfWord(PAGES, "fox"), 1, {
      at: null,
      inView: () => ({ pageIndex: 0, start }),
      settled: true,
    }),
  ).toBe(2);
});

it("shows the words before and after a hit, from the start of a word to the end of one", () => {
  const pages = [
    pageOf(
      "The river is brown in the spring, when the snow melts in the hills",
      "above the town, and the slow current carries the fine sand to the bay.",
    ),
  ];
  expect(shown(pages, hitAt(hitsOfWord(pages, "current"), 0))).toBe(
    "…above the town, and the slow [current] carries the fine sand to the bay.",
  );
  expect(shown(pages, hitAt(hitsOfWord(pages, "brown"), 0))).toBe(
    "The river is [brown] in the spring, when the snow melts in the hills above the…",
  );
});

it("puts a word that a line end divides together again, and keeps the hyphen of a compound", () => {
  const pages = [pageOf("The sedi-", "ment has pre-", "1900 layers.")];
  expect(shown(pages, hitAt(hitsOfWord(pages, "layers"), 0))).toBe(
    "The sediment has pre-1900 [layers].",
  );
  const chinese = [pageOf("河水在春天", "是棕色的。")];
  expect(shown(chinese, hitAt(hitsOfWord(chinese, "棕色"), 0))).toBe(
    "河水在春天是[棕色]的。",
  );
});

it("shows one hit over a page end as one piece of text", () => {
  const pages = [
    pageOf("It carries the sand past the old"),
    pageOf("stone bridge and into the bay."),
  ];
  expect(
    shown(pages, {
      match: { pageIndex: 0, matchIndex: 0 },
      spans: [
        { pageIndex: 0, start: 20, length: 12 },
        { pageIndex: 1, start: 0, length: 12 },
      ],
    }),
  ).toBe("It carries the sand [past the old] [stone bridge] and into the bay.");
});

it("shows the whole sentence of a hit", () => {
  const pages = [
    pageOf(
      "The mill is old. The river that turns its wheel is brown in the spring, when the",
      "snow melts in the hills above the town. Nobody works there.",
    ),
  ];
  const hit = hitAt(hitsOfWord(pages, "snow"), 0);
  expect(shown(pages, hit, true).trim()).toBe(
    "The river that turns its wheel is brown in the spring, when the [snow] melts in the hills above the town.",
  );
});

it("finds the sentences with each of the words when no text has the phrase", () => {
  const page = pageOf(
    "Sand comes from the river. The river is brown, and its sand is fine.",
    "The sand of the bay is white. A river runs by.",
  );
  const text = page.text.replaceAll("\n", "");
  const words = ["sand", "river"];
  const matches = Array.from(
    text.matchAll(/sand|river/gi),
    ({ 0: word, index }) => [index, word.length] as const,
  );
  const found = sentencesWithAll(page, 0, { words, matches });
  expect(found.starts).toEqual([0, 31]);
  expect(shown([page], found.hit(1), true).trim()).toBe(
    "The [river] is brown, and its [sand] is fine.",
  );
  expect(found.hit(1).match).toEqual({ pageIndex: 0, matchIndex: 2 });
});

it.each([
  ["全球气候变化加快。", /气候|变化/g, ["气候", "变化"], [2]],
  ["采用AI气候模型。", /AI|气候/g, ["AI", "气候"], [2]],
  ["このネコはねる。", /ネコ|ねる/g, ["ネコ", "ねる"], [2]],
  ["เขาไปดูหนัง", /ไป|ดู/g, ["ไป", "ดู"], [3]],
  ["부산 지역 연구 결과입니다.", /산|연구/g, ["산", "연구"], []],
  ["부산 지역 연구 자료입니다.", /부산|연구/g, ["부산", "연구"], [0]],
  ["Un café noir.", /é|noir/g, ["é", "noir"], []],
  ["Une e\u0301tude récente.", /e\u0301t|récente/g, ["ét", "récente"], []],
  ["They offer help. A form of help.", /of|help/g, ["of", "help"], [24]],
  [
    "It is a system. This paper has an effect on it.",
    /is|paper/gi,
    ["is", "paper"],
    [],
  ],
] as const)("finds short words in %s", (...[text, pattern, words, starts]) => {
  const page = pageOf(text);
  const matches = Array.from(
    page.text.matchAll(pattern),
    ({ 0: word, index }) => [index, word.length] as const,
  );
  expect(sentencesWithAll(page, 0, { words, matches }).starts).toEqual(starts);
});

it("takes whole words from a long selection", () => {
  expect(firstWords("  two\nlines  ")).toBe("two lines");
  const long = firstWords("word ".repeat(60));
  expect(long).toHaveLength(199);
  expect(long.endsWith("word")).toBe(true);
});
