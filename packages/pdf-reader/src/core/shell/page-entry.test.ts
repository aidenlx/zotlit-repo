import { expect, it } from "vitest";

import { pageIndexOf, pageOfAll, pageTexts } from "#/core/shell/page-entry.ts";

const LABELS = ["i", "ii", "1", "2", " 3 "];
const printed = { labels: LABELS, pageCount: 5, from: 0 };
const plain = { labels: null, pageCount: 5, from: 0 };

it("reads a typed number as the printed one first, and else as the place in the file", () => {
  const typed = ["ii", "1", " 3 ", "4", "5"];
  expect(typed.map((text) => pageIndexOf(text, printed))).toEqual([
    1, 2, 4, 3, 4,
  ]);
  expect(typed.map((text) => pageIndexOf(text, plain))).toEqual([
    null,
    0,
    2,
    3,
    4,
  ]);
});

it("takes the nearest page when several pages print the same number, and the earlier one of two as near", () => {
  const labels = ["1", "2", "3", "1", "2", "3"];
  const nearest = (text: string, from: number) =>
    pageIndexOf(text, { labels, pageCount: 6, from });
  expect([nearest("3", 4), nearest("3", 0), nearest("3", 5)]).toEqual([
    5, 2, 5,
  ]);
  expect(
    pageIndexOf("1", { labels: ["1", "2", "1"], pageCount: 3, from: 1 }),
  ).toBe(0);
});

it.each(["", "  ", "0", "6", "-1", "1.5", "iv", "1e1"])(
  "finds no page for %j",
  (text) => {
    expect(pageIndexOf(text, printed)).toBeNull();
    expect(pageIndexOf(text, plain)).toBeNull();
  },
);

it("names a page with the number in use, and tells the other one only when it differs", () => {
  const textsOf = (pageIndex: number, showPageLabels: boolean) => {
    const texts = pageTexts(pageIndex, { labels: LABELS, showPageLabels });
    return [texts, pageOfAll(texts, 5)];
  };
  expect(textsOf(2, true)).toEqual([
    { page: "1", other: { kind: "in-file", page: "3" } },
    "1 (3 / 5)",
  ]);
  expect(textsOf(2, false)).toEqual([
    { page: "3", other: { kind: "printed", page: "1" } },
    "3 / 5",
  ]);
  const numbered = { labels: ["1", ""], showPageLabels: true };
  expect(pageTexts(0, numbered)).toEqual({ page: "1", other: null });
  expect(pageTexts(1, numbered)).toEqual({ page: "2", other: null });
});
