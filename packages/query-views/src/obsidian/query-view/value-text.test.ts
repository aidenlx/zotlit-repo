import type { QueryViewValue } from "#worker/item-query/query-view.ts";
import { expect, it } from "vitest";

import { cellContentModel, cellText, shownCellText } from "./value-text.ts";

it("presents each Error Value in a list with its warning code and message", () => {
  const error = (text: string): QueryViewValue => ({
    kind: "error",
    code: "unparseable-text",
    message: `number() cannot read "${text}" as a number.`,
  });

  expect(
    cellContentModel(
      [1, error("a"), null, error("b")],
      '1, Error: number() cannot read "a" as a number., Error: number() cannot read "b" as a number.',
    ),
  ).toEqual({
    kind: "list",
    entries: [
      { kind: "text", text: "1" },
      {
        kind: "error",
        code: "unparseable-text",
        message: 'number() cannot read "a" as a number.',
      },
      {
        kind: "error",
        code: "unparseable-text",
        message: 'number() cannot read "b" as a number.',
      },
    ],
  });
});

it.each<[string, QueryViewValue, string]>([
  ["dateAdded", "2026-01-31T08:15:00Z", "DateValue(2026-01-31T08:15:00Z)"],
  ["accessDate", "2026-01-31", "DateValue(2026-01-31)"],
  ["accessDate", "last spring", "last spring"],
  [
    "attachments[].dateAdded",
    ["2026-01-31T08:15:00Z", "2026-02-01T09:00:00Z"],
    "DateValue(2026-01-31T08:15:00Z), DateValue(2026-02-01T09:00:00Z)",
  ],
  ["formula.dateAdded", "2026-01-31", "2026-01-31"],
  ["title", "2026-01-31", "2026-01-31"],
])(
  "shows a timestamp field in the format of Obsidian, and each other value as it is: %s %j",
  (property, value, shown) => {
    expect(shownCellText(property, value)).toBe(shown);
  },
);

it.each<[string, QueryViewValue, string]>([
  ["comment", "H<sub>2</sub>O", "H2O"],
  ["annotations[].text", ["<b>a</b>", "List<String>"], "a, List<String>"],
  ["title", "H<sub>2</sub>O", "H<sub>2</sub>O"],
])(
  "shows the text of an annotation without the tags of its format: %s %j",
  (property, value, shown) => {
    expect(cellText(property, value)).toBe(shown);
  },
);

it("keeps the ISO text of a timestamp field for a copy or an export", () => {
  expect(cellText("dateAdded", "2026-01-31T08:15:00Z")).toBe(
    "2026-01-31T08:15:00Z",
  );
});
