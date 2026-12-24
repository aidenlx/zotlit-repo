import type { QueryViewRow } from "#desktop/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import { layoutRows, nameableGroups } from "./rows.ts";

function row(
  key: string,
  item: string | undefined,
  {
    itemTitle,
    attachment = "ATTACHMT",
    color = "#ffd400",
    colorName = "yellow",
    tags = [],
    collections = [],
  }: {
    itemTitle: string | null;
    attachment?: string;
    color?: string;
    colorName?: string | null;
    tags?: string[];
    collections?: string[];
  },
): QueryViewRow {
  return {
    indexedKey: key,
    attachmentIndexedKey: attachment,
    ...(item === undefined ? {} : { itemIndexedKey: item }),
    values: {
      "item.title": itemTitle,
      "attachment.title": "Full text PDF",
      color,
      colorName,
      tags,
      "item.collections": collections,
    },
  };
}

const ROWS = [
  row("ANNOT001", "ITEMBBBB", { itemTitle: "Ten simple rules" }),
  row("ANNOT002", "ITEMAAAA", { itemTitle: "Deep learning" }),
  row("ANNOT003", "ITEMBBBB", { itemTitle: "Ten simple rules" }),
  row("ANNOT004", undefined, { itemTitle: null, attachment: "STANDALN" }),
];

const placed = (shown: ReturnType<typeof layoutRows>) =>
  shown.rows.map((r) => [r.annotationKey, r.group?.label]);

describe("layoutRows", () => {
  it("keeps the query's order when the view has no grouping", () => {
    const shown = layoutRows(ROWS, { from: "annotations" });
    expect(shown.rows.map((r) => r.annotationKey)).toEqual([
      "ANNOT001",
      "ANNOT002",
      "ANNOT003",
      "ANNOT004",
    ]);
    expect(shown.rows.every((r) => !r.group)).toBe(true);
    expect(shown.groups).toEqual([]);
    expect(shown.count).toBe(4);
  });

  it("groups by Item in the order of the Items' titles, named by its title", () => {
    const shown = layoutRows(ROWS, {
      from: "annotations",
      groupBy: {
        property: "item.indexedKey",
        direction: "ASC",
      },
    });
    expect(
      shown.rows.map((r) => [r.annotationKey, r.attachmentKey, r.group?.label]),
    ).toEqual([
      ["ANNOT002", "ATTACHMT", "Deep learning"],
      // A standalone Attachment has no Item: it stands under its own title.
      ["ANNOT004", "STANDALN", "Full text PDF"],
      ["ANNOT001", "ATTACHMT", "Ten simple rules"],
      ["ANNOT003", "ATTACHMT", "Ten simple rules"],
    ]);
  });

  it("orders the groups from Z to A for a descending grouping, and keeps the rows' order in a group", () => {
    const shown = layoutRows(ROWS, {
      from: "annotations",
      groupBy: {
        property: "item.indexedKey",
        direction: "DESC",
      },
    });
    expect(shown.rows.map((r) => r.annotationKey)).toEqual([
      "ANNOT001",
      "ANNOT003",
      "ANNOT004",
      "ANNOT002",
    ]);
  });

  it("puts the group of no value last in both directions", () => {
    const rows = [
      row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
      row("ANNOT002", "ITEMAAAA", { itemTitle: "A", tags: ["method"] }),
      row("ANNOT003", "ITEMAAAA", { itemTitle: "A", tags: ["figure"] }),
    ];
    const order = (direction: "ASC" | "DESC") =>
      layoutRows(rows, {
        from: "annotations",
        groupBy: {
          property: "tags[]",
          direction,
        },
      }).groups.map((g) => g.value);
    expect(order("ASC")).toEqual(["figure", "method", null]);
    expect(order("DESC")).toEqual(["method", "figure", null]);
  });

  it("groups by Attachment, named by its title", () => {
    const shown = layoutRows(ROWS, {
      from: "annotations",
      groupBy: {
        property: "attachment.indexedKey",
        direction: "ASC",
      },
    });
    expect(shown.groups.map((g) => [g.value, g.label, g.count])).toEqual([
      ["ATTACHMT", "Full text PDF", 3],
      ["STANDALN", "Full text PDF", 1],
    ]);
  });

  it("groups by colour, named by the colour", () => {
    const shown = layoutRows(
      [
        row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
        row("ANNOT002", "ITEMAAAA", {
          itemTitle: "A",
          color: "#ff6666",
          colorName: "red",
        }),
        row("ANNOT003", "ITEMAAAA", {
          itemTitle: "A",
          color: "#123456",
          colorName: null,
        }),
      ],
      {
        from: "annotations",
        groupBy: { property: "colorName", direction: "ASC" },
      },
    );
    expect(placed(shown)).toEqual([
      // A colour outside Zotero's palette is its own group, named by its hex.
      ["ANNOT003", "#123456"],
      ["ANNOT002", "Red"],
      ["ANNOT001", "Yellow"],
    ]);
    expect(shown.groups.map((g) => g.value)).toEqual([
      "#123456",
      "red",
      "yellow",
    ]);
  });

  it("shows a card with two tags in both tag groups, and counts it once", () => {
    const shown = layoutRows(
      [
        row("ANNOT001", "ITEMAAAA", {
          itemTitle: "A",
          tags: ["figure", "method"],
        }),
        row("ANNOT002", "ITEMAAAA", { itemTitle: "A", tags: ["method"] }),
        row("ANNOT003", "ITEMAAAA", { itemTitle: "A" }),
      ],
      {
        from: "annotations",
        groupBy: { property: "tags[]", direction: "ASC" },
      },
    );
    expect(placed(shown)).toEqual([
      ["ANNOT001", "figure"],
      ["ANNOT001", "method"],
      ["ANNOT002", "method"],
      ["ANNOT003", "No value"],
    ]);
    expect(shown.groups.map((g) => [g.value, g.count])).toEqual([
      ["figure", 1],
      ["method", 2],
      [null, 1],
    ]);
    expect(shown.count).toBe(3);
  });

  it("groups by collection path, with the Item's every collection", () => {
    const shown = layoutRows(
      [
        row("ANNOT001", "ITEMAAAA", {
          itemTitle: "A",
          collections: ["Thesis/Chapter 1", "Reading"],
        }),
      ],
      {
        from: "annotations",
        groupBy: { property: "item.collections[]", direction: "ASC" },
      },
    );
    expect(placed(shown)).toEqual([
      ["ANNOT001", "Reading"],
      ["ANNOT001", "Thesis/Chapter 1"],
    ]);
  });

  it("shows only the groups of a Manual group order, in its order", () => {
    const shown = layoutRows(
      [
        row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
        row("ANNOT002", "ITEMAAAA", {
          itemTitle: "A",
          color: "#ff6666",
          colorName: "red",
        }),
        row("ANNOT003", "ITEMAAAA", {
          itemTitle: "A",
          color: "#5fb236",
          colorName: "green",
        }),
        row("ANNOT004", "ITEMAAAA", { itemTitle: "A" }),
      ],
      {
        from: "annotations",
        groupBy: { property: "colorName", direction: "ASC" },
        groupOrder: ["red", "blue", "yellow"],
      },
    );
    expect(placed(shown)).toEqual([
      ["ANNOT002", "Red"],
      ["ANNOT001", "Yellow"],
      ["ANNOT004", "Yellow"],
    ]);
    // Every group the rows hold, the shown ones first in their order; a value
    // of the order that no row holds has no group.
    expect(shown.groups.map((g) => [g.value, g.count, g.shown])).toEqual([
      ["red", 1, true],
      ["yellow", 2, true],
      ["green", 1, false],
    ]);
    expect(shown.count).toBe(3);
  });

  const COLORS = [
    row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
    row("ANNOT002", "ITEMAAAA", {
      itemTitle: "A",
      color: "#ff6666",
      colorName: "red",
    }),
    row("ANNOT003", "ITEMAAAA", {
      itemTitle: "A",
      color: "#5fb236",
      colorName: "green",
    }),
  ];

  it("shows the name of a group over its label, and sorts the groups by what shows", () => {
    const shown = layoutRows(COLORS, {
      from: "annotations",
      groupBy: { property: "colorName", direction: "ASC" },
      groupNames: { yellow: "Claim", red: "Question", blue: "Method" },
    });
    expect(placed(shown)).toEqual([
      ["ANNOT001", "Claim"],
      ["ANNOT003", "Green"],
      ["ANNOT002", "Question"],
    ]);
    expect(shown.groups.map((g) => [g.value, g.label, g.defaultLabel])).toEqual(
      [
        ["yellow", "Claim", "Yellow"],
        ["green", "Green", "Green"],
        ["red", "Question", "Red"],
      ],
    );
  });

  it("orders and hides named groups by their values, and keeps two groups of one name apart", () => {
    const shown = layoutRows(COLORS, {
      from: "annotations",
      groupBy: { property: "colorName", direction: "ASC" },
      groupOrder: ["red", "yellow"],
      groupNames: { yellow: "Claim", red: "Claim" },
    });
    expect(shown.groups.map((g) => [g.value, g.label, g.shown])).toEqual([
      ["red", "Claim", true],
      ["yellow", "Claim", true],
      ["green", "Green", false],
    ]);
    expect(shown.rows.map((r) => r.group?.key)).toEqual(["red", "yellow"]);
  });

  it("names a tag and the group of no value", () => {
    const shown = layoutRows(
      [
        row("ANNOT001", "ITEMAAAA", { itemTitle: "A", tags: ["todo"] }),
        row("ANNOT002", "ITEMAAAA", { itemTitle: "A", tags: ["constructor"] }),
        row("ANNOT003", "ITEMAAAA", { itemTitle: "A" }),
      ],
      {
        from: "annotations",
        groupBy: { property: "tags[]", direction: "ASC" },
        groupNames: { todo: "To read", "": "Untagged" },
      },
    );
    expect(placed(shown)).toEqual([
      ["ANNOT002", "constructor"],
      ["ANNOT001", "To read"],
      ["ANNOT003", "Untagged"],
    ]);
  });
});

describe("nameableGroups", () => {
  const nameable = (
    rows: QueryViewRow[],
    view: Parameters<typeof layoutRows>[1],
  ) =>
    nameableGroups(view, layoutRows(rows, view).groups).map(
      ({ group, defaultLabel, name }) => [group, defaultLabel, name],
    );

  it("lists the groups of the results by their default labels, then the standard colors, then the other named groups", () => {
    const rows = [
      row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
      row("ANNOT002", "ITEMAAAA", {
        itemTitle: "A",
        color: "#a6507b",
        colorName: "plum",
      }),
    ];
    expect(
      nameable(rows, {
        from: "annotations",
        groupBy: { property: "colorName", direction: "DESC" },
        groupNames: { yellow: "Aside", red: "Question", "#123456": "Old" },
      }),
    ).toEqual([
      ["plum", "Plum", ""],
      ["yellow", "Yellow", "Aside"],
      ["red", "Red", "Question"],
      ["green", "Green", ""],
      ["blue", "Blue", ""],
      ["purple", "Purple", ""],
      ["magenta", "Magenta", ""],
      ["orange", "Orange", ""],
      ["gray", "Gray", ""],
      ["#123456", "#123456", "Old"],
    ]);
  });

  it("lists only the groups of the results and the named ones for a property with open values", () => {
    expect(
      nameable(
        [
          row("ANNOT001", "ITEMAAAA", { itemTitle: "A" }),
          row("ANNOT002", "ITEMAAAA", {
            itemTitle: "A",
            tags: ["todo", "constructor"],
          }),
        ],
        {
          from: "annotations",
          groupBy: { property: "tags[]", direction: "ASC" },
          groupNames: { figure: "Figures" },
        },
      ),
    ).toEqual([
      ["constructor", "constructor", ""],
      ["todo", "todo", ""],
      ["", "No value", ""],
      ["figure", "figure", "Figures"],
    ]);
  });
});
