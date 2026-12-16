import { describe, expect, it } from "vitest";

import { filterVocabulary, operatorLabel } from "./match.fields.tsx";

import { filterFields } from "#core/filter-fields/fields.ts";

const NO_VALUES = { tags: [], collections: [], libraries: [] };

describe("the words of a filter row", () => {
  const fields = filterFields("items");
  const year = fields.find(({ kind }) => kind === "year")!;
  const month = fields.find(({ path }) => path === "date.month")!;

  it("says that a negated span keeps the papers with no year", () => {
    expect(
      ["not-on-or-after", "not-on-or-before", "not-between"].map((operator) =>
        operatorLabel(year, operator as "not-between"),
      ),
    ).toEqual([
      "has no year, or is before",
      "has no year, or is after",
      "has no year, or is not between",
    ]);
    expect(operatorLabel(month, "not-on-or-after")).toBe(
      "is empty, or is before",
    );
  });

  it("tells Author and Creator apart in the field menu", () => {
    const kinds = filterVocabulary("items", { values: NO_VALUES }).kinds;
    const shown = (kind: string) => {
      const entry = kinds.find((candidate) => candidate.kind === kind)!;
      return [entry.label, entry.detail];
    };
    expect(shown("author")).toEqual([
      "Author",
      "Words of a name, in any order",
    ]);
    expect(shown("creators")).toEqual([
      "Creator (full name)",
      "Whole name, as Zotero stores it",
    ]);
  });
});
