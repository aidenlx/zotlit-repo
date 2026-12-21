import type {
  FilterField,
  FilterOperator,
} from "#core/filter-fields/fields.ts";
import { describe, expect, it } from "vitest";

import { filterVocabulary, operatorLabel } from "./match.fields.tsx";

import {
  filterFields,
  freshFilterRow,
  rowOperators,
} from "#core/filter-fields/fields.ts";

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
    expect(shown("author")).toEqual(["Author", "Words of a name"]);
    expect(shown("creators")).toEqual(["Creator (full name)", "Whole name"]);
  });
});

describe("the operator menu of each row kind", () => {
  const field = (
    dataset: "items" | "attachments" | "annotations",
    find: (field: FilterField) => boolean,
  ) => filterFields(dataset, { search: true }).find(find)!;
  const menu = (of: FilterField, operator?: FilterOperator) =>
    Object.fromEntries(
      rowOperators(of, {
        ...freshFilterRow(of),
        ...(operator && { operator }),
      }).map((offered) => [offered, operatorLabel(of, offered)]),
    );

  it("offers each row kind its own supported operators", () => {
    const offered = (dataset: "items" | "annotations", kind: string) =>
      Object.keys(menu(field(dataset, (value) => value.kind === kind)));
    expect(offered("items", "collection")).toEqual([
      "within",
      "within-any-of",
      "not-within",
      "contains",
      "does-not-contain",
      "contains-any",
      "contains-all",
      "is-empty",
      "is-not-empty",
    ]);
    expect(offered("items", "year")).toEqual([
      "is",
      "is-any-of",
      "is-not",
      "before",
      "after",
      "on-or-before",
      "on-or-after",
      "between",
      "not-between",
      "not-on-or-after",
      "not-on-or-before",
    ]);
    expect(
      Object.keys(
        menu(
          field("items", ({ kind }) => kind === "year"),
          "not-is",
        ),
      ),
    ).toContain("not-is");
    expect(
      Object.keys(menu(field("items", ({ path }) => path === "date.month"))),
    ).toEqual(
      expect.arrayContaining([
        "not-between",
        "not-on-or-after",
        "not-on-or-before",
      ]),
    );
    for (const [dataset, kind] of [
      ["items", "item-type"],
      ["items", "match-color"],
      ["annotations", "color"],
    ] as const) {
      expect(offered(dataset, kind)).toEqual(["is", "is-any-of", "is-not"]);
    }
    expect(offered("items", "item-title")).toEqual([
      "contains",
      "does-not-contain",
      "contains-match-case",
      "does-not-contain-match-case",
      "is",
      "is-not",
      "is-empty",
      "is-not-empty",
    ]);
    expect(
      Object.keys(
        menu({ kind: "custom:done", path: "vault.done", type: "boolean" }),
      ),
    ).toEqual(["is-true", "is-false"]);
    expect(offered("items", "author")).toEqual([
      "contains",
      "does-not-contain",
      "contains-any",
    ]);
    expect(offered("items", "tag-line")).toEqual([
      "contains",
      "does-not-contain",
      "contains-any",
      "does-not-contain-any",
    ]);
  });

  it("gives the operators of one row labels that differ, so a researcher can tell them apart", () => {
    for (const dataset of ["items", "attachments", "annotations"] as const)
      for (const search of [false, true])
        for (const of of filterFields(dataset, { search }))
          for (const operator of [undefined, "not-is"] as const) {
            if (
              operator &&
              !rowOperators(of, freshFilterRow(of)).includes("is-not")
            )
              continue;
            const labels = Object.values(menu(of, operator));
            expect({ dataset, kind: of.kind, labels }).toEqual({
              dataset,
              kind: of.kind,
              labels: [...new Set(labels)],
            });
          }
  });
});
