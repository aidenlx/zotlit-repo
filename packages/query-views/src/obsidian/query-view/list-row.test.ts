import type { ListMetrics } from "#core/query-view/list-heights.ts";
import type { QueryViewValue } from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import { LIST_LAYOUT_DEFAULTS } from "./list-layout.tsx";
import type { ListRows } from "./list-row.tsx";
import { listRowPlan, listRowText, separatedBefore } from "./list-row.tsx";
import type { RecordCells } from "./record-rows.tsx";
import type { PropertyEntry } from "./view-properties.ts";

import { prepareRow, rowHeight } from "#core/query-view/list-heights.ts";

const property = (path: string): PropertyEntry => ({
  path,
  label: path,
  displayName: null,
  searchTerms: [],
  kind: "field",
  nested: false,
  formula: null,
  issue: null,
  fits: true,
  place: 0,
});

const PROPERTIES = ["title", "date", "itemType"].map(property);

const record = (
  cells: readonly string[],
  values: Partial<Record<string, QueryViewValue>> = {},
): RecordCells => ({
  row: {
    indexedKey: "1:ITEMAAAA",
    values: Object.fromEntries(
      PROPERTIES.map(({ path }, at) => [path, values[path] ?? cells[at]!]),
    ),
  },
  cells,
  vault: cells.map(() => null),
});

const INLINE: ListRows = {
  properties: PROPERTIES,
  options: { ...LIST_LAYOUT_DEFAULTS, separator: " · " },
};
const INDENTED: ListRows = {
  properties: PROPERTIES,
  options: { ...LIST_LAYOUT_DEFAULTS, indentProperties: true },
};

describe("listRowText", () => {
  it("plans the same first and indented lines that text and drawing consume", () => {
    const entry = record(["A title", "", "Book"]);
    expect(listRowPlan(entry, INLINE)).toEqual({ first: [0, 2], rest: [] });
    expect(listRowPlan(entry, INDENTED)).toEqual({
      first: [0],
      rest: [2],
    });
  });

  it("gives an empty first line where the view shows no properties", () => {
    expect(
      listRowText(
        { row: { indexedKey: "ITEMAAAA", values: {} }, cells: [], vault: [] },
        { properties: [], options: INLINE.options },
      ),
    ).toEqual({ first: "", rest: [] });
  });

  it("joins the shown properties on one line by the separator, and leaves an empty one out", () => {
    expect(listRowText(record(["A title", "", "Book"]), INLINE)).toEqual({
      first: "A title · Book",
      rest: [],
    });
  });

  it("puts each property after the first on a line of its own where they are indented", () => {
    expect(listRowText(record(["A title", "2020", "Book"]), INDENTED)).toEqual({
      first: "A title",
      rest: ["2020", "Book"],
    });
  });

  it("gives no text for a row that shows a vault property or an Error Value", () => {
    const vault: RecordCells = {
      ...record(["A title", "read", "Book"]),
      vault: [null, { note: true, value: "read" }, null],
    };
    const error = record(["A title", "Not a date", "Book"], {
      date: { kind: "error", code: "bad-date", message: "Not a date" },
    });
    expect(listRowText(vault, INLINE)).toBeNull();
    expect(listRowText(error, INLINE)).toBeNull();
  });

  it("writes no separator before or after the block of the matches of a search", () => {
    const properties = ["title", "matches", "matchCount", "date"].map(property);
    const first = [0, 1, 2, 3];
    expect(
      first.map((part) => separatedBefore(properties, first, part)),
    ).toEqual([false, false, false, true]);
  });

  it("gives no text for a row that shows the matches of a search, whose block the list measures", () => {
    const matches: RecordCells = {
      row: {
        indexedKey: "ITEMAAAA",
        values: {
          title: "A title",
          matches: [
            {
              kind: "item",
              key: "ITEMAAAA",
              field: "title",
              snippet: "A title",
              ranges: [[2, 7]],
            },
          ],
        },
      },
      cells: ["A title", "[item, title] A title"],
      vault: [null, null],
    };
    expect(
      listRowText(matches, {
        properties: ["title", "matches"].map(property),
        options: INLINE.options,
      }),
    ).toBeNull();
  });
});

describe("a List row's predicted height", () => {
  const metrics = (width: number, size = 12): ListMetrics => ({
    font: `normal 400 ${size}px sans-serif`,
    lineHeight: 20,
    width,
    indent: 24,
    padding: 4,
  });
  const lines = (row: RecordCells, rows: ListRows, at: ListMetrics) =>
    (rowHeight(prepareRow(listRowText(row, rows)!, at.font), at) - at.padding) /
    at.lineHeight;
  const row = record(["A title of twenty characters", "", ""]);

  it("takes as many lines as its text wraps to at the list's width and font, and one line at least", () => {
    expect(lines(row, INLINE, metrics(180))).toBe(1);
    expect(lines(row, INLINE, metrics(60))).toBe(3);
    expect(lines(row, INLINE, metrics(180, 24))).toBe(2);
    expect(lines(record(["", "", ""]), INLINE, metrics(60))).toBe(1);
  });

  it("wraps each indented property line at the width less the indent", () => {
    const indented = record(["A title", "12345678", "Book"]);
    expect(lines(indented, INDENTED, metrics(60))).toBe(1 + 2 + 1);
  });
});
