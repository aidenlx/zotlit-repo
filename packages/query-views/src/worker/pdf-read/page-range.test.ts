import { describe, expect, it } from "vitest";

import { pageLabelRange, placeRange } from "./page-range.ts";

describe("a range of places", () => {
  it.for([
    ["7", { first: 6, end: 7 }],
    ["7-9", { first: 6, end: 9 }],
    ["7 – 9", { first: 6, end: 9 }],
    ["7-", { first: 6, end: 12 }],
    ["11-40", { first: 10, end: 12 }],
    ["13", { fault: "not-found", asked: "13" }],
    ["9-7", { fault: "order", asked: "9-7" }],
    ["0", { fault: "form", asked: "0" }],
    ["xii", { fault: "form", asked: "xii" }],
  ] as const)("reads %s", ([text, range]) => {
    expect(placeRange(text, 12)).toEqual(range);
  });
});

describe("a range of page labels", () => {
  const LABELS = [null, "ii", "iii", "696", "697", "698", "A-1", "A-2"];
  it.for([
    ["697", { first: 4, end: 5 }],
    ["II-696", { first: 1, end: 4 }],
    ["697-", { first: 4, end: 8 }],
    ["A-1", { first: 6, end: 7 }],
    ["a-1–a-2", { first: 6, end: 8 }],
    ["697-720", { first: 4, end: 8 }],
    ["697-20", { fault: "not-found", asked: "20" }],
    ["698-696", { fault: "order", asked: "698-696" }],
    ["12", { fault: "not-found", asked: "12" }],
    ["-697", { fault: "not-found", asked: "-697" }],
  ] as const)("reads %s", ([text, range]) => {
    expect(pageLabelRange(text, LABELS)).toEqual(range);
  });
});
