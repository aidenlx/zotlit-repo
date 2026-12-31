import { describe, expect, it } from "vitest";

import type { ColumnMenuInput } from "./column-menu.ts";
import { columnMenuEdit, columnMenuEntries } from "./column-menu.ts";

import { parseQueryFile } from "#core/query-view/query-file.ts";

const ALL = {
  properties: true,
  group: true,
  columnWidth: true,
  propertyPages: true,
};

const BASE: ColumnMenuInput = {
  path: "title",
  kind: "field",
  at: 1,
  count: 3,
  rtl: false,
  sized: false,
  touch: false,
  can: ALL,
  sortable: true,
  sort: [],
  groupBy: undefined,
  grouping: null,
};

const read = (input: Partial<ColumnMenuInput>) =>
  columnMenuEntries({ ...BASE, ...input }).map((group) =>
    group.map(
      ({ action, disabled, checked }) =>
        action + (disabled ? " (disabled)" : "") + (checked ? " ✓" : ""),
    ),
  );

describe("columnMenuEntries", () => {
  it("offers Group by only for a property the dataset groups by, checked while the view groups by it", () => {
    expect(read({ path: "tags", grouping: "tags[]" })[0]).toEqual([
      "hide",
      "group",
    ]);
    expect(
      read({
        path: "tags",
        grouping: "tags[]",
        groupBy: { property: "tags[]", direction: "DESC" },
      })[0],
    ).toEqual(["hide", "group ✓"]);
  });

  it("disables the move toward an edge the column stands at, in either direction", () => {
    expect(read({ at: 0 })[1]).toEqual([
      "move-left (disabled)",
      "move-right",
      "reset-width (disabled)",
    ]);
    expect(read({ at: 0, rtl: true })[1]).toEqual([
      "move-left",
      "move-right (disabled)",
      "reset-width (disabled)",
    ]);
    expect(read({ at: 2, sized: true })[1]).toEqual([
      "move-left",
      "move-right (disabled)",
      "reset-width",
    ]);
  });

  it("leads to the resize handle only on a touch screen, and where the host saves a width", () => {
    expect(read({ touch: true })[1]).toEqual([
      "move-left",
      "move-right",
      "resize",
      "reset-width (disabled)",
    ]);
    expect(
      read({ touch: true, can: { ...ALL, columnWidth: false } })[1],
    ).toEqual(["move-left", "move-right"]);
  });

  it("disables the sorts of a column ZotLit Query cannot sort by, but still clears a sort it holds", () => {
    expect(
      read({
        sortable: false,
        sort: [{ property: "title", direction: "ASC" }],
      })[2],
    ).toEqual(["sort-asc (disabled) ✓", "sort-desc (disabled)", "clear-sort"]);
  });

  it("leaves out what the host cannot save, and the groups left empty", () => {
    expect(
      read({
        can: {
          properties: false,
          group: false,
          columnWidth: false,
          propertyPages: false,
        },
        grouping: "itemType",
      }),
    ).toEqual([
      ["move-left", "move-right"],
      ["sort-asc", "sort-desc"],
    ]);
  });
});

describe("a column menu edit", () => {
  const file = parseQueryFile(`views:
  - type: table
    name: Reading list
    from: items
    order:
      - title
      - itemType
      - date
    sort:
      - property: date
        direction: DESC
      - property: title
        direction: ASC
    columnSize:
      date: 160
`);
  const view = file.views[0]!;
  const edit = (
    action: Parameters<typeof columnMenuEdit>[0]["action"],
    path: string,
    grouping: string | null = null,
  ) => columnMenuEdit({ action, file, view, path, grouping, rtl: false });

  it("puts the chosen sort first, keeps its other sorts, and clears only the chosen sort", () => {
    expect(edit("sort-desc", "title")?.sort).toEqual([
      { property: "title", direction: "DESC" },
      { property: "date", direction: "DESC" },
    ]);
    expect(edit("clear-sort", "date")?.sort).toEqual([
      { property: "title", direction: "ASC" },
    ]);
  });

  it("hides a column and groups by a property once", () => {
    expect(edit("hide", "date")?.order).toEqual(["title", "itemType"]);
    expect(edit("group", "title")).toBeNull();
    expect(edit("group", "itemType", "itemType")).toEqual({
      groupBy: { property: "itemType", direction: "ASC" },
      groupOrder: undefined,
    });
    expect(
      columnMenuEdit({
        action: "group",
        file,
        view: {
          ...view,
          groupBy: { property: "itemType", direction: "ASC" },
        },
        path: "itemType",
        grouping: "itemType",
        rtl: false,
      }),
    ).toBeNull();
  });

  it("moves a column one place and resets only a width the view keeps", () => {
    expect(edit("move-left", "date")?.order).toEqual([
      "title",
      "date",
      "itemType",
    ]);
    expect(edit("reset-width", "title")).toBeNull();
    expect(edit("reset-width", "date")?.columnSize).toBeUndefined();
  });
});
