import { describe, expect, it } from "vitest";

import { missingRanges, presenceOf, presentBytes, withRange } from "./store.ts";

describe("presenceOf", () => {
  it("merges overlapping ranges", () => {
    expect(
      presenceOf([
        { start: 0, end: 10 },
        { start: 5, end: 15 },
      ]),
    ).toEqual([{ start: 0, end: 15 }]);
  });

  it("merges adjacent ranges", () => {
    expect(
      presenceOf([
        { start: 0, end: 10 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([{ start: 0, end: 20 }]);
  });

  it("keeps the end of a range that contains a later one", () => {
    expect(
      presenceOf([
        { start: 0, end: 100 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([{ start: 0, end: 100 }]);
  });

  it("sorts ranges given out of order", () => {
    expect(
      presenceOf([
        { start: 30, end: 40 },
        { start: 3, end: 8 },
        { start: 0, end: 5 },
      ]),
    ).toEqual([
      { start: 0, end: 8 },
      { start: 30, end: 40 },
    ]);
  });

  it("drops empty ranges", () => {
    expect(
      presenceOf([
        { start: 5, end: 5 },
        { start: 9, end: 4 },
        { start: 0, end: 3 },
      ]),
    ).toEqual([{ start: 0, end: 3 }]);
  });
});

describe("withRange", () => {
  it("joins the two ranges that a new range bridges", () => {
    const presence = presenceOf([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
    ]);
    expect(withRange(presence, { start: 10, end: 20 })).toEqual([
      { start: 0, end: 30 },
    ]);
  });

  it("puts a range that touches nothing in its place", () => {
    const presence = presenceOf([
      { start: 0, end: 10 },
      { start: 40, end: 50 },
    ]);
    expect(withRange(presence, { start: 20, end: 30 })).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
      { start: 40, end: 50 },
    ]);
  });
});

describe("missingRanges", () => {
  const presence = presenceOf([
    { start: 10, end: 20 },
    { start: 30, end: 40 },
  ]);

  it("is empty for a range that is fully present", () => {
    expect(missingRanges(presence, { start: 12, end: 18 })).toEqual([]);
  });

  it("is the whole range when no byte of it is present", () => {
    expect(missingRanges(presence, { start: 50, end: 60 })).toEqual([
      { start: 50, end: 60 },
    ]);
  });

  it("gives the gaps at both ends and between two present ranges", () => {
    expect(missingRanges(presence, { start: 5, end: 45 })).toEqual([
      { start: 5, end: 10 },
      { start: 20, end: 30 },
      { start: 40, end: 45 },
    ]);
  });

  it("gives the gap of a range that starts and ends inside present ranges", () => {
    expect(missingRanges(presence, { start: 15, end: 35 })).toEqual([
      { start: 20, end: 30 },
    ]);
  });

  it("counts no byte present for a range that only touches present edges", () => {
    expect(missingRanges(presence, { start: 20, end: 30 })).toEqual([
      { start: 20, end: 30 },
    ]);
  });

  it("is empty for an empty range", () => {
    expect(missingRanges(presence, { start: 25, end: 25 })).toEqual([]);
  });
});

describe("presentBytes", () => {
  it("adds the length of each present range", () => {
    expect(
      presentBytes(
        presenceOf([
          { start: 10, end: 20 },
          { start: 30, end: 45 },
        ]),
      ),
    ).toBe(25);
  });

  it("is zero for an empty presence map", () => {
    expect(presentBytes(presenceOf([]))).toBe(0);
  });
});
