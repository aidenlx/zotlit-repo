import { describe, expect, it } from "vitest";

import { filterFields } from "@zotlit/template-workbench/core/filter-fields/index.ts";

import { filterFieldLabel, vaultFilterFields } from "./filter-popover.tsx";
import { viewProperties } from "./view-properties.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";

const file = parseQueryFile(`properties:
  title:
    displayName: Work
  vault.reading-status:
    displayName: Reading stage
views:
  - type: table
    name: Reading list
    from: items
`);
const view = file.views[0]!;
const properties = viewProperties(file, view, {
  vaultNames: ["reading-status", "done"],
});

describe("Filter fields of a Query View", () => {
  it("gives vault properties their bracket path, inferred type and Display Name", () => {
    const types = new Map<string, "text" | "checkbox">([
      ["reading-status", "text"],
      ["done", "checkbox"],
    ] as const);
    const fields = vaultFilterFields(
      ["reading-status", "done"],
      { propertyType: (name) => types.get(name) ?? "text" },
      properties,
    );

    expect(fields).toEqual([
      {
        kind: "custom:vault.reading-status",
        path: 'vault["reading-status"]',
        type: "text",
        label: "Reading stage",
      },
      {
        kind: "custom:vault.done",
        path: 'vault["done"]',
        type: "boolean",
        label: "done (note)",
      },
    ]);
  });

  it("uses a field's Display Name in a condition and keeps its supplied label first", () => {
    const title = filterFields("items").find(
      (field) => field.path === "title",
    )!;

    expect(filterFieldLabel(title, properties)).toBe("Work");
    expect(
      filterFieldLabel({ ...title, label: "Supplied title" }, properties),
    ).toBe("Supplied title");
  });
});
