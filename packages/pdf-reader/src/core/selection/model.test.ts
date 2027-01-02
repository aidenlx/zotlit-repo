import type { TextSpan } from "#/core/selection/span.ts";
import { expect, it } from "vitest";

import type { StructuredChar } from "@zotlit/pdf-structure";

import { placedWords, sentenceOfPart } from "#/core/selection/model.ts";

const PAGES = ["First one here. Then another", "ends on this page. Last."].map(
  (text, pageIndex) => {
    const words = text.split(" ");
    return words.flatMap((word, at) =>
      Array.from(word, (c, index) => {
        const x = 100 + 5 * (words.slice(0, at).join(" ").length + 1 + index);
        const isLast = index === word.length - 1;
        const char: Partial<StructuredChar> = {
          c,
          pageIndex,
          rect: [x, 700, x + 5, 708],
          inlineRect: [x, 699, x + 5, 709],
          rotation: 0,
          spaceAfter: isLast && at < words.length - 1,
          wordBreakAfter: isLast,
          lineBreakAfter: isLast && at === words.length - 1,
        };
        return char as StructuredChar;
      }),
    );
  },
);

const charsOf = (pageIndex: number) => PAGES[pageIndex] ?? null;

const span = (
  [fromPage, from]: readonly [number, number],
  [toPage, to]: readonly [number, number],
): TextSpan => ({
  anchor: { pageIndex: fromPage, offset: from },
  head: { pageIndex: toPage, offset: to },
});

it("finds the whole sentence for a part of it, and nothing for the sentence itself, for more than it, or where the press gives a word", () => {
  const text = "Mice slept. Sleep improved recall. Rates reached 50% (";
  const chars = Array.from(text, (c, at) => {
    const char: Partial<StructuredChar> = {
      c,
      fontName: "Times",
      fontSize: 8,
      baseline: 700,
      rotation: 0,
      rect: [at * 5, 700, at * 5 + 5, 708],
      inlineRect: [at * 5, 700, at * 5 + 5, 708],
    };
    return char as StructuredChar;
  });
  const words = (part: string, turned = false) => {
    const from = text.indexOf(part);
    const to = from + part.length;
    return turned ? span([0, to], [0, from]) : span([0, from], [0, to]);
  };
  const found = (chosen: TextSpan) => {
    const sentence = sentenceOfPart(chosen, (at) => (at === 0 ? chars : null));
    return sentence && text.slice(sentence.anchor.offset, sentence.head.offset);
  };
  const whole = "Sleep improved recall.";
  expect(found(words("improved"))).toBe(whole);
  expect(found(words("improved recall.", true))).toBe(whole);
  expect(found(words(whole))).toBeNull();
  expect(found(words(whole, true))).toBeNull();
  expect(found(words("slept. Sleep"))).toBeNull();
  expect(found(words("reached"))).toBeNull();
});

it("gives the words of two pages in reading order, whichever end moved", () => {
  const { selected } = placedWords(span([1, 4], [0, 17]), charsOf);
  expect(selected.text).toBe("another ends");
  expect(selected.pages.map(({ pageIndex }) => pageIndex)).toEqual([0, 1]);
});

it("leaves out a page on which it ends before the first character", () => {
  const { selected } = placedWords(span([0, 17], [1, 0]), charsOf);
  expect(selected.pages.map(({ pageIndex }) => pageIndex)).toEqual([0]);
});
