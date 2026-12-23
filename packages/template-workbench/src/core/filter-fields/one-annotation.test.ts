import { describe, expect, it } from "vitest";

import { ATTACHMENTS, ITEMS } from "@zotlit/item-query";

import {
  annotationFields,
  filterFields,
  filterOperators,
  formatFilterRow,
  formatOneAnnotation,
  parseFilterRow,
  parseOneAnnotation,
} from "./index.ts";

describe("a group about one annotation", () => {
  it.each([
    {
      name: "a color and a tag, as a search writes them",
      text: 'annotations.filter(value.colorName == "yellow" && (value.tags.contains("a") || value.attachment.tags.contains("a") || tags.contains("a"))).length > 0',
      conditions: [
        'value.colorName == "yellow"',
        '(value.tags.contains("a") || value.attachment.tags.contains("a") || tags.contains("a"))',
      ],
    },
    {
      name: "one condition",
      text: 'annotations.filter(value.type == "note").length > 0',
      conditions: ['value.type == "note"'],
    },
    {
      name: "a condition with an or of its own",
      text: "annotations.filter(value.text.isEmpty() || value.comment.isEmpty()).length > 0",
      conditions: ["value.text.isEmpty() || value.comment.isEmpty()"],
    },
  ])("reads $name, and writes the same text", ({ text, conditions }) => {
    expect(parseOneAnnotation(text)).toEqual(conditions);
    expect(formatOneAnnotation(conditions)).toBe(text);
  });

  it("keeps an or whole beside another condition", () => {
    expect(formatOneAnnotation(["value.a || value.b", "value.c"])).toBe(
      "annotations.filter((value.a || value.b) && value.c).length > 0",
    );
  });

  it.each([
    'annotations.filter(value.type == "note").length > 1',
    'annotations.filter(value.type == "note").length == 0',
    'attachments.filter(value.tags.contains("a")).length > 0',
    "annotations.length > 0",
    'hasColor("yellow")',
    "annotations.filter(",
  ])("reads no group in %s", (text) => {
    expect(parseOneAnnotation(text)).toBeNull();
  });
});

describe("the conditions of a group about one annotation", () => {
  it.each([ITEMS, ATTACHMENTS])(
    "writes rows that the engine plans for $id, and reads each one back",
    (engine) => {
      const fields = annotationFields(engine.id);
      expect(fields).not.toEqual([]);
      const wrong = fields.flatMap((field) =>
        filterOperators(field).flatMap((operator) => {
          const value =
            field.type === "number"
              ? "2"
              : field.type === "date"
                ? "2020-01-01"
                : "a";
          const many = value === "2" ? ["2", "3"] : [value, "b"];
          const row = { kind: field.kind, operator, value, values: many };
          const text = formatFilterRow(row, fields)!;
          const read = parseFilterRow(text, fields);
          const plan = engine.planFilter(formatOneAnnotation([text]));
          return read?.kind === field.kind &&
            read.operator === operator &&
            formatFilterRow(read, fields) === text &&
            !("kind" in plan)
            ? []
            : [{ text, read, plan }];
        }),
      );
      expect(wrong).toEqual([]);
    },
  );

  it("offers no field of the item, and keeps the tags of the annotation apart from the tags of its line", () => {
    const fields = annotationFields("items");
    const kindOf = (text: string) => parseFilterRow(text, fields)?.kind;
    expect(kindOf('value.tags.contains("a")')).toBe("tags");
    expect(
      kindOf(
        '!(value.tags.containsAny("a", "b") || value.attachment.tags.containsAny("a", "b") || tags.containsAny("a", "b"))',
      ),
    ).toBe("tag-line");
    expect(
      kindOf(
        '(value.tags.contains("a") || value.attachment.tags.contains("b") || tags.contains("a"))',
      ),
    ).toBeUndefined();
    expect(fields.map(({ kind }) => kind)).not.toContain("item-title");
    expect(parseFilterRow('hasTag("a")', filterFields("items"))?.kind).toBe(
      "tag-line",
    );
    expect(kindOf('hasTag("a")')).toBeUndefined();
  });
});
