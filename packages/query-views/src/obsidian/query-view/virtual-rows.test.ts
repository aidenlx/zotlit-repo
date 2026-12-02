import { describe, expect, it } from "vitest";

import {
  drawnRows,
  flow,
  heldRow,
  heldVirtualizer,
  learn,
  screenRows,
  withPinned,
} from "./virtual-rows.ts";

describe("flow", () => {
  it("leaves the room of the entries before, between and after the drawn ones", () => {
    expect(
      flow(
        [
          { index: 3, start: 70, end: 80 },
          { index: 4, start: 80, end: 90 },
          { index: 9, start: 130, end: 140 },
        ],
        40,
        240,
      ),
    ).toEqual({
      entries: [
        { index: 3, before: 30 },
        { index: 4, before: 0 },
        { index: 9, before: 40 },
      ],
      after: 100,
    });
  });

  it("leaves the whole list as room where nothing is drawn", () => {
    expect(flow([], 0, 500)).toEqual({ entries: [], after: 500 });
  });
});

describe("heldRow", () => {
  const drawn = [
    { index: 0, start: 40, end: 70 },
    { index: 498, start: 14980, end: 15010 },
    { index: 499, start: 15010, end: 15040 },
    { index: 500, start: 15040, end: 15070 },
  ];

  it("names the first entry under the top edge and how far the edge is inside it", () => {
    expect(heldRow(drawn, 15020)).toEqual({ index: 499, inside: 10 });
  });

  it("holds no entry of a list at its top, or with no entry under the edge", () => {
    expect(heldRow(drawn, 0)).toBeNull();
    expect(heldRow(drawn, 20000)).toBeNull();
    expect(heldRow([], 300)).toBeNull();
  });
});

describe("withPinned", () => {
  const range = { startIndex: 10, endIndex: 12, overscan: 1, count: 100 };

  it("adds the pinned entries to the range, in order", () => {
    expect(withPinned(range, [50, 0])).toEqual([0, 9, 10, 11, 12, 13, 50]);
  });

  it("drops a pinned entry the list no longer holds", () => {
    expect(withPinned(range, [-1, 100, 11])).toEqual([9, 10, 11, 12, 13]);
  });
});

describe("learn", () => {
  it("takes the median height of each kind with five measured entries", () => {
    const rows = [31, 31, 30, 52, 31].map((size) => ({ kind: "row", size }));
    const headings = [38, 38].map((size) => ({ kind: "heading", size }));
    expect(learn([...rows, ...headings])).toEqual(new Map([["row", 31]]));
  });
});

describe("screenRows", () => {
  it("counts the entries whose estimated heights fill the window", () => {
    expect(screenRows(100, () => 30, 600)).toBe(20);
    expect(screenRows(100, (index) => (index === 0 ? 300 : 30), 600)).toBe(11);
  });

  it("counts every entry of a list shorter than the window, and at least one", () => {
    expect(screenRows(5, () => 30, 600)).toBe(5);
    expect(screenRows(0, () => 30, 600)).toBe(1);
    expect(screenRows(100, () => 900, 600)).toBe(1);
  });
});

describe("drawnRows", () => {
  it("draws one screen of entries first, then one more screen in each later task", () => {
    const step = 20;
    let drawn = 0;
    const seen: number[] = [];
    for (;;) {
      const shown = drawnRows({ count: 70, drawn, step, all: false });
      seen.push(shown);
      if (shown >= 70) break;
      drawn = shown + step;
    }
    expect(seen).toEqual([20, 40, 60, 70]);
  });

  it("draws every entry at once for printing", () => {
    expect(drawnRows({ count: 70, drawn: 0, step: 20, all: true })).toBe(70);
  });

  it("keeps the drawn entries when new results come in, and draws the rest later", () => {
    expect(drawnRows({ count: 90, drawn: 60, step: 20, all: false })).toBe(60);
    expect(drawnRows({ count: 30, drawn: 60, step: 20, all: false })).toBe(30);
  });
});

describe("heldVirtualizer", () => {
  it("builds no virtualizer for a short list", () => {
    expect(heldVirtualizer(null, false, () => ({}))).toBeNull();
  });

  it("builds one when a rerun passes the threshold, and keeps it when a later rerun goes back under", () => {
    const built = heldVirtualizer<object>(null, true, () => ({}));
    expect(built).not.toBeNull();
    expect(heldVirtualizer(built, true, () => ({}))).toBe(built);
    expect(heldVirtualizer(built, false, () => ({}))).toBe(built);
  });
});
