import { describe, expect, it } from "vitest";

import { formatProfileStamp, parseProfileStamp } from "./profile-stamp.ts";

const ID = "V1StGXR8Z5jd";

describe("parseProfileStamp", () => {
  it.each([
    ["a label and the ID", `Reading notes (${ID})`],
    ["a label that ends in a parenthesis", `Notes (draft) (${ID})`],
    ["a label that holds another ID", `Copy of (abcdefghijkl) (${ID})`],
    ["a label hint that the Profile no longer has", `Old name (${ID})`],
    ["a bare ID", ID],
    ["a one-item Properties list", [`Reading notes (${ID})`]],
  ])("reads the ID from %s", (_, value) => {
    expect(parseProfileStamp(value)?.id).toBe(ID);
  });

  it("keeps a value with no ID as its text, so the diagnostic shows it verbatim", () => {
    expect(parseProfileStamp("Reading notes")).toEqual({
      stamp: "Reading notes",
      id: undefined,
    });
  });
});

it.each([
  ["  Reading notes ", "Reading notes"],
  [" Reading  notes ", "Reading  notes"],
  [" Reading\tnotes ", "Reading\tnotes"],
  [" Notes: draft, v2 (old)! ", "Notes: draft, v2 (old)!"],
  [" 阅读笔记 · Gödel–Escher ", "阅读笔记 · Gödel–Escher"],
])(
  "formatProfileStamp writes the label %j trimmed and otherwise unchanged before the ID",
  (label, written) => {
    expect(formatProfileStamp({ id: ID, label })).toBe(`${written} (${ID})`);
  },
);
