import { describe, expect, it } from "vitest";

import type { PlacedPart } from "./fold.ts";
import { foldOf, foldParts } from "./fold.ts";

describe("foldParts", () => {
  it("gives each word and each condition once, and no OR or parenthesis", () => {
    const text = 'tag:x -color:red memory "a b" -survey OR (c OR d)';
    expect(
      foldParts(text).map(({ from, to, filter }) => ({
        text: text.slice(from, to),
        filter,
      })),
    ).toEqual([
      { text: "tag:x", filter: true },
      { text: "-color:red", filter: true },
      { text: "memory", filter: false },
      { text: '"a b"', filter: false },
      { text: "-survey", filter: false },
      { text: "c", filter: false },
      { text: "d", filter: false },
    ]);
  });
});

describe("foldOf", () => {
  const part = (
    from: number,
    filter: boolean,
    [endLine, endOffset]: readonly [number, number],
  ): PlacedPart => ({ from, to: from + 1, filter, endLine, endOffset });

  it("hides each part below the second line and each part under the sign", () => {
    const parts = [
      part(0, true, [0, 100]),
      part(2, false, [1, 80]),
      part(4, true, [1, 150]),
      part(6, false, [2, 40]),
      part(8, true, [3, 40]),
    ];
    expect(foldOf(parts, 120).hidden).toEqual(
      parts.slice(2).map(({ from, to, filter }) => ({ from, to, filter })),
    );
  });

  it("hides a part on the second line only when it ends past the start of the sign", () => {
    const at = (endOffset: number) =>
      foldOf([part(0, false, [1, endOffset])], 120).hidden.length;
    expect([at(119), at(120), at(121)]).toEqual([0, 0, 1]);
  });
});
