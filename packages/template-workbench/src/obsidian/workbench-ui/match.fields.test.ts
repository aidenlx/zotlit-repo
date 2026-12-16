import type {
  FilterField,
  FilterOperator,
} from "#core/filter-fields/fields.ts";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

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

  it("names each operator with the message of its row kind", () => {
    expect(menu(field("items", ({ kind }) => kind === "collection"))).toEqual({
      within: m.workbench_filter_op_within(),
      "within-any-of": m.workbench_filter_op_within_one_of(),
      "not-within": m.workbench_filter_op_not_within(),
      contains: m.workbench_filter_op_in(),
      "does-not-contain": m.workbench_filter_op_not_in(),
      "contains-any": m.workbench_filter_op_in_one_of(),
      "contains-all": m.workbench_filter_op_in_all_of(),
      "is-empty": m.workbench_filter_op_is_empty(),
      "is-not-empty": m.workbench_filter_op_is_not_empty(),
    });
    expect(menu(field("items", ({ kind }) => kind === "year"))).toEqual({
      is: m.workbench_filter_op_is(),
      "is-any-of": m.workbench_filter_op_is_one_of(),
      "is-not": m.workbench_filter_op_is_not(),
      before: m.workbench_filter_op_before(),
      after: m.workbench_filter_op_after(),
      "on-or-before": m.workbench_filter_op_on_or_before(),
      "on-or-after": m.workbench_filter_op_on_or_after(),
      between: m.workbench_filter_op_between(),
      "not-between": m.workbench_filter_op_year_not_between(),
      "not-on-or-after": m.workbench_filter_op_year_not_on_or_after(),
      "not-on-or-before": m.workbench_filter_op_year_not_on_or_before(),
    });
    expect(
      menu(
        field("items", ({ kind }) => kind === "year"),
        "not-is",
      ),
    ).toMatchObject({ "not-is": m.workbench_filter_op_is_not() });
    expect(menu(field("items", ({ path }) => path === "date.month"))).toEqual(
      expect.objectContaining({
        "not-between": m.workbench_filter_op_not_between(),
        "not-on-or-after": m.workbench_filter_op_not_on_or_after(),
        "not-on-or-before": m.workbench_filter_op_not_on_or_before(),
      }),
    );
    expect(menu(field("items", ({ kind }) => kind === "item-type"))).toEqual({
      is: m.workbench_filter_op_is(),
      "is-any-of": m.workbench_filter_op_is_one_of(),
      "is-not": m.workbench_filter_op_is_not(),
    });
    expect(menu(field("items", ({ kind }) => kind === "match-color"))).toEqual({
      is: m.workbench_filter_op_is(),
      "is-any-of": m.workbench_filter_op_is_one_of(),
      "is-not": m.workbench_filter_op_is_not(),
    });
    expect(menu(field("annotations", ({ kind }) => kind === "color"))).toEqual({
      is: m.workbench_filter_op_is(),
      "is-any-of": m.workbench_filter_op_is_one_of(),
      "is-not": m.workbench_filter_op_is_not(),
    });
    expect(menu(field("items", ({ kind }) => kind === "item-title"))).toEqual({
      contains: m.workbench_filter_op_contains(),
      "does-not-contain": m.workbench_filter_op_does_not_contain(),
      "contains-match-case": m.workbench_filter_op_contains_match_case(),
      "does-not-contain-match-case":
        m.workbench_filter_op_does_not_contain_match_case(),
      is: m.workbench_filter_op_is(),
      "is-not": m.workbench_filter_op_is_not(),
      "is-empty": m.workbench_filter_op_is_empty(),
      "is-not-empty": m.workbench_filter_op_is_not_empty(),
    });
    expect(
      menu({ kind: "custom:done", path: "vault.done", type: "boolean" }),
    ).toEqual({
      "is-true": m.workbench_filter_op_is_true(),
      "is-false": m.workbench_filter_op_is_false(),
    });
    expect(menu(field("items", ({ kind }) => kind === "author"))).toEqual({
      contains: m.workbench_filter_op_has_name(),
      "does-not-contain": m.workbench_filter_op_does_not_have_name(),
      "contains-any": m.workbench_filter_op_has_any_name(),
    });
    expect(menu(field("items", ({ kind }) => kind === "tag-line"))).toEqual({
      contains: m.workbench_filter_op_has(),
      "does-not-contain": m.workbench_filter_op_does_not_have(),
      "contains-any": m.workbench_filter_op_has_any(),
      "does-not-contain-any": m.workbench_filter_op_has_none(),
    });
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
