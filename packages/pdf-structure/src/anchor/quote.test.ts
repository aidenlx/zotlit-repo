import type { StructuredChar } from "#chars.ts";
import { expect, it } from "vitest";

import { anchorOfRanges } from "./quote.ts";

const charsOf = (...lines: string[]): StructuredChar[] =>
  lines.flatMap((line) =>
    line.split(" ").flatMap((word, at, words) =>
      Array.from(word, (c, index) => {
        const ends = index === word.length - 1;
        const endsLine = ends && at === words.length - 1;
        return {
          c,
          u: c,
          spaceAfter: ends && !endsLine,
          lineBreakAfter: endsLine,
          ignorable: endsLine && c === "-",
        } satisfies Partial<StructuredChar> as StructuredChar;
      }),
    ),
  );

const pageOf = (
  pageIndex: number,
  [from, to]: readonly [number, number],
  ...lines: string[]
) => ({ pageIndex, chars: charsOf(...lines), from, to });

it("quotes the text of the ranges with the words beside it, over a line end with a hyphen", () => {
  const page = pageOf(4, [4, 19], "Each environ-", "ment has a river");
  expect(anchorOfRanges([page], null)).toMatchObject({
    exact: "environ- ment has",
    prefix: "Each ",
    suffix: " a river",
    hint: { pageIndex: 4 },
  });
});

it("goes on to the next page only, and gives nothing for a range with no text", () => {
  const first = pageOf(0, [4, 8], "The river");
  const next = pageOf(1, [0, 5], "rises again");
  expect(anchorOfRanges([first, next], null)).toMatchObject({
    exact: "iver rises",
    hint: { pageIndex: 0, endPageIndex: 1 },
  });
  const far = anchorOfRanges([first, { ...next, pageIndex: 2 }], null);
  expect(far).toMatchObject({ exact: "iver" });
  expect(far!.hint).not.toHaveProperty("endPageIndex");
  expect(anchorOfRanges([{ ...first, to: 4 }], null)).toBeNull();
  expect(
    anchorOfRanges([pageOf(0, [0, 1], "\u{a0}", "river")], null),
  ).toBeNull();
});
