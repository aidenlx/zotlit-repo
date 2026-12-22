import type {
  FilterField,
  FilterOperator,
} from "#core/filter-fields/fields.ts";
import { describe, expect, it } from "vitest";

import { operatorLabel } from "./match.fields.tsx";

import {
  filterFields,
  freshFilterRow,
  rowOperators,
} from "#core/filter-fields/fields.ts";

describe("the operator menu of each row kind", () => {
  const menu = (of: FilterField, operator?: FilterOperator) =>
    Object.fromEntries(
      rowOperators(of, {
        ...freshFilterRow(of),
        ...(operator && { operator }),
      }).map((offered) => [offered, operatorLabel(of, offered)]),
    );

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
