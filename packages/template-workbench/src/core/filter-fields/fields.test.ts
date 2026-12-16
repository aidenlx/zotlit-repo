import { describe, expect, it } from "vitest";

import type { FilterField, FilterFieldKind, FilterOperator } from "./fields.ts";
import {
  filterFields,
  filterOperators,
  formatFilterRow,
  freshFilterRow,
  parseFilterRow,
  rowOperators,
  withHeldChoice,
  withOperator,
} from "./fields.ts";

const ANNOTATION_KINDS: FilterFieldKind[] = [
  "color",
  "tags",
  "comment",
  "text",
  "page",
  "date-added",
  "date-modified",
  "item-title",
  "author",
  "creators",
  "first-author",
  "year",
  "item-type",
  "collection",
  "library",
  "tag-line",
  "attachment-title",
  "file-type",
];

const leading = (fields: readonly FilterField[]) =>
  fields
    .map((field) => field.kind)
    .filter((kind) => !kind.startsWith("field:"));

describe("filterFields", () => {
  it("offers Annotation, Item and Attachment conditions on Annotations", () => {
    expect(leading(filterFields("annotations"))).toEqual(ANNOTATION_KINDS);
  });

  it("offers every field the dataset's planner can read, after the common ones", () => {
    const fields = filterFields("items");
    const at = (path: string) => fields.findIndex((f) => f.path === path);
    expect(fields.find((f) => f.path === "publicationTitle")).toMatchObject({
      kind: "field:publicationTitle",
      type: "text",
    });
    expect(fields.find((f) => f.path === "dateAdded")?.type).toBe("date");
    expect(fields.find((f) => f.path === "date.month")?.type).toBe("number");
    expect(at("DOI")).toBeGreaterThan(at("tags"));
    expect(at("date.text")).toBe(-1);
    expect(fields.filter((f) => f.path === "date.year")).toHaveLength(1);
  });

  it("offers a whole date field beside its parts", () => {
    const type = (dataset: "annotations" | "items", path: string) =>
      filterFields(dataset).find((f) => f.path === path)?.type;
    expect(type("items", "date")).toBe("date");
    expect(type("items", "filingDate")).toBe("date");
    expect(type("annotations", "item.issueDate")).toBe("date");
    expect(type("items", "firstAuthor")).toBeUndefined();
  });

  it("offers the Item's fields on the datasets below it", () => {
    expect(
      filterFields("annotations").find(
        (f) => f.path === "item.publicationTitle",
      )?.type,
    ).toBe("text");
    expect(
      filterFields("attachments").find((f) => f.path === "exists")?.type,
    ).toBe("boolean");
  });

  it("carries the words a list finds a field by", () => {
    const journal = filterFields("items").find(
      (f) => f.path === "publicationTitle",
    );
    expect(journal?.searchTerms).toContain("journal");
  });

  it("writes and reads a condition by the field's name alone", () => {
    const fields = filterFields("items");
    const field = fields.find((f) => f.path === "publicationTitle")!;
    const row = { ...freshFilterRow(field), value: "Nature" };
    const text = formatFilterRow(row, fields)!;
    expect(text).toBe('publicationTitle.icontains("Nature")');
    expect(parseFilterRow(text, fields)).toEqual(row);
  });

  it("names Item fields without a prefix on Items, and offers the Item's Tags, the tags of its line and the colors of its Annotations", () => {
    const fields = filterFields("items");
    expect(leading(fields)).toEqual([
      "item-title",
      "author",
      "creators",
      "first-author",
      "year",
      "item-type",
      "collection",
      "library",
      "tags",
      "tag-line",
      "annotation-color",
    ]);
    expect(fields.find((field) => field.kind === "year")?.path).toBe(
      "date.year",
    );
  });

  it("names Attachment fields without a prefix on Attachments", () => {
    const fields = filterFields("attachments");
    expect(fields.find((field) => field.kind === "file-type")?.path).toBe(
      "fileType",
    );
    expect(fields.find((field) => field.kind === "item-title")?.path).toBe(
      "item.title",
    );
  });
});

describe("formatFilterRow", () => {
  const fields = filterFields("annotations");
  it.each([
    [
      { kind: "color", operator: "is", value: "yellow", values: [] },
      'colorName == "yellow"',
    ],
    [
      {
        kind: "comment",
        operator: "does-not-contain",
        value: "todo",
        values: [],
      },
      '!comment.icontains("todo")',
    ],
    [
      { kind: "comment", operator: "is-empty", value: "", values: [] },
      "comment.isEmpty()",
    ],
    [
      {
        kind: "tags",
        operator: "contains-any",
        value: "",
        values: ["figure", "method"],
      },
      'tags.containsAny("figure", "method")',
    ],
    [
      {
        kind: "collection",
        operator: "within",
        value: "Thesis/Methods",
        values: [],
      },
      'item.collections.within("Thesis/Methods")',
    ],
    [
      { kind: "year", operator: "on-or-after", value: "2020", values: [] },
      "item.date.year >= 2020",
    ],
    [
      {
        kind: "date-added",
        operator: "before",
        value: "2024-05-01",
        values: [],
      },
      'dateAdded < date("2024-05-01")',
    ],
    [
      {
        kind: "first-author",
        operator: "contains",
        value: "Lovelace",
        values: [],
      },
      'item.firstAuthor.fullName.icontains("Lovelace")',
    ],
    [
      { kind: "library", operator: "is-not", value: "group:4815", values: [] },
      'library != "group:4815"',
    ],
    [
      { kind: "file-type", operator: "is", value: "pdf", values: [] },
      'attachment.fileType == "pdf"',
    ],
  ] as const)("writes %j as %s", (row, text) => {
    expect(formatFilterRow({ ...row, values: [...row.values] }, fields)).toBe(
      text,
    );
    expect(parseFilterRow(text, fields)).toEqual({
      ...row,
      values: [...row.values],
    });
  });

  it("stores nothing for the starting row of every condition, which has no value", () => {
    for (const field of fields.filter((f) => f.type !== "boolean"))
      expect(formatFilterRow(freshFilterRow(field), fields)).toBeNull();
  });

  it("stores an empty test without a value", () => {
    const title = fields.find((field) => field.kind === "item-title")!;
    expect(
      formatFilterRow(
        { kind: "item-title", operator: "is-empty", value: "", values: [] },
        fields,
      ),
    ).toBe(`${title.path}.isEmpty()`);
  });
});

describe("a filter that a person saved", () => {
  const fields = filterFields("items");

  it("reads !(… == …) as a row that writes the same text, also after an edit of its value", () => {
    const row = parseFilterRow("!(date.year == 2019)", fields);
    expect(row).toMatchObject({ kind: "year", value: "2019" });
    expect(formatFilterRow(row!, fields)).toBe("!(date.year == 2019)");
    expect(formatFilterRow({ ...row!, value: "2020" }, fields)).toBe(
      "!(date.year == 2020)",
    );
  });

  it("offers one is-not operator in the menu, the form that the row holds", () => {
    const year = fields.find((field) => field.kind === "year")!;
    const row = parseFilterRow("!(date.year == 2019)", fields)!;
    expect(rowOperators(year, row)).toContain(row.operator);
    expect(rowOperators(year, row)).not.toContain("is-not");
    expect(rowOperators(year, freshFilterRow(year))).toContain("is-not");
    expect(rowOperators(year, freshFilterRow(year))).not.toContain(
      row.operator,
    );
  });

  it("keeps a span in the wrong order as code, because the row writes a span in the right order", () => {
    expect(
      parseFilterRow("(date.year >= 2019 && date.year <= 2015)", fields),
    ).toBeNull();
    expect(
      parseFilterRow("!(date.year >= 2019 && date.year <= 2015)", fields),
    ).toBeNull();
  });

  it("keeps a span with < as code, because no row writes it", () => {
    expect(
      parseFilterRow("(date.year >= 2015 && date.year < 2020)", fields),
    ).toBeNull();
  });
});

describe("a quoted value on a number field", () => {
  const numberPaths = (dataset: "items" | "attachments" | "annotations") =>
    filterFields(dataset)
      .filter((field) => field.type === "number")
      .map((field) => field.path);

  it("stays code alone, in a list, under !( ) and as a bound of a span, because the engine finds no row for it", () => {
    for (const dataset of ["items", "attachments", "annotations"] as const) {
      const fields = filterFields(dataset);
      const paths = numberPaths(dataset);
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths)
        for (const text of [
          `${path} == "2019"`,
          `${path} != "2019"`,
          `${path} >= "2019"`,
          `(${path} == "2019" || ${path} == 2020)`,
          `(${path} == 2019 || ${path} == "2020")`,
          `!(${path} == "2019")`,
          `(${path} >= "2015" && ${path} <= 2019)`,
          `!(${path} >= 2015 && ${path} <= "2019")`,
        ])
          expect({ dataset, text, row: parseFilterRow(text, fields) }).toEqual({
            dataset,
            text,
            row: null,
          });
    }
  });
});

describe("parseFilterRow", () => {
  const fields = filterFields("annotations");
  it.each([
    'colorName == "yellow" && comment != null',
    "item.date.year >= 2020 + 1",
    'tags.contains("a", "b")',
    "unknownField == 1",
    "colorName ==",
    'title.contains("Ada")',
  ])("keeps %s as an expression", (text) => {
    expect(parseFilterRow(text, fields)).toBeNull();
  });

  it("reads a condition in parentheses", () => {
    expect(parseFilterRow('(colorName != "red")', fields)).toEqual({
      kind: "color",
      operator: "is-not",
      value: "red",
      values: [],
    });
  });
});

describe("a field the host adds", () => {
  const status = {
    kind: "custom:reading-status",
    path: 'vault["reading-status"]',
    type: "text",
    label: "reading-status",
  } as const;
  const fields = [...filterFields("items"), status];

  it.each([
    [
      { kind: status.kind, operator: "is", value: "read", values: [] },
      'vault["reading-status"] == "read"',
    ],
    [
      { kind: status.kind, operator: "contains", value: "re", values: [] },
      'vault["reading-status"].icontains("re")',
    ],
    [
      { kind: status.kind, operator: "is-not-empty", value: "", values: [] },
      '!vault["reading-status"].isEmpty()',
    ],
  ] as const)(
    "writes %j in bracket form as %s, and reads it back",
    (row, text) => {
      expect(formatFilterRow({ ...row, values: [] }, fields)).toBe(text);
      expect(parseFilterRow(text, fields)).toEqual({ ...row, values: [] });
    },
  );
});

describe("a boolean field", () => {
  const done = {
    kind: "custom:done",
    path: "vault.done",
    type: "boolean",
    label: "done",
  } as const;
  const fields = [...filterFields("items"), done];

  it("offers is true and is false, and starts a row at is true", () => {
    expect(freshFilterRow(done)).toEqual({
      kind: done.kind,
      operator: "is-true",
      value: "",
      values: [],
    });
  });

  it.each([
    ["is-true", "vault.done == true"],
    ["is-false", "vault.done == false"],
  ] as const)(
    "writes %s as %s, with no value, and reads it back",
    (operator, text) => {
      const row = { kind: done.kind, operator, value: "", values: [] };
      expect(formatFilterRow(row, fields)).toBe(text);
      expect(parseFilterRow(text, fields)).toEqual(row);
    },
  );

  it("reads a comparison with a string as no row of the field", () => {
    expect(parseFilterRow('vault.done == "true"', fields)).toBeNull();
  });
});

describe("text containment rows", () => {
  const vault: FilterField = {
    kind: "custom:journal",
    path: 'vault["journal"]',
    type: "text",
  };
  const fields = [...filterFields("items"), vault];
  const operators = [
    ["contains", 'icontains("Nature")'],
    ["does-not-contain", 'icontains("Nature")'],
    ["contains-match-case", 'contains("Nature")'],
    ["does-not-contain-match-case", 'contains("Nature")'],
  ] as const;

  it.each(operators)(
    "round trips %s on a title and a vault text field",
    (operator, call) => {
      for (const field of [
        fields.find((entry) => entry.path === "title")!,
        vault,
      ]) {
        const row = { ...freshFilterRow(field), operator, value: "Nature" };
        const text = `${operator.startsWith("does-not") ? "!" : ""}${field.path}.${call}`;
        expect(formatFilterRow(row, fields)).toBe(text);
        expect(parseFilterRow(text, fields)).toEqual(row);
        for (const [next] of operators)
          expect(withOperator(row, next)).toEqual({ ...row, operator: next });
      }
    },
  );

  it("reads a saved contains expression as a match-case row", () => {
    expect(parseFilterRow('title.contains("x")', fields)).toEqual({
      kind: "item-title",
      operator: "contains-match-case",
      value: "x",
      values: [],
    });
  });

  it.each(["tags", "collections"])("keeps contains on %s", (path) => {
    const field = fields.find((entry) => entry.path === path)!;
    for (const operator of ["contains", "does-not-contain"] as const) {
      const row = { ...freshFilterRow(field), operator, value: "Nature" };
      const text = `${operator === "does-not-contain" ? "!" : ""}${path}.contains("Nature")`;
      expect(formatFilterRow(row, fields)).toBe(text);
      expect(parseFilterRow(text, fields)).toEqual(row);
    }
    expect(parseFilterRow(`${path}.icontains("Nature")`, fields)).toBeNull();
  });
});

describe("the short forms of the search as rows", () => {
  type Case = readonly [
    dataset: "items" | "attachments" | "annotations",
    kind: FilterFieldKind,
    operator: FilterOperator,
    value: string | readonly string[],
    text: string,
  ];
  const CASES: readonly Case[] = [
    ["items", "author", "contains", "Posner", 'creators.named("Posner")'],
    [
      "items",
      "author",
      "does-not-contain",
      "Posner",
      '!creators.named("Posner")',
    ],
    [
      "items",
      "author",
      "contains-any",
      ["Posner", "张三"],
      'creators.named("Posner", "张三")',
    ],
    [
      "annotations",
      "author",
      "contains",
      "Posner",
      'item.creators.named("Posner")',
    ],
    [
      "attachments",
      "author",
      "contains",
      "Posner",
      'item.creators.named("Posner")',
    ],
    ["items", "tag-line", "contains", "to-read", 'hasTag("to-read")'],
    ["items", "tag-line", "does-not-contain", "to-read", '!hasTag("to-read")'],
    [
      "items",
      "tag-line",
      "contains-any",
      ["To-Read", "to-read"],
      'hasTag("To-Read", "to-read")',
    ],
    [
      "items",
      "tag-line",
      "does-not-contain-any",
      ["To-Read", "to-read"],
      '!hasTag("To-Read", "to-read")',
    ],
    ["attachments", "tag-line", "contains", "to-read", 'hasTag("to-read")'],
    ["annotations", "tag-line", "contains", "to-read", 'hasTag("to-read")'],
    ["items", "annotation-color", "contains", "red", 'hasColor("red")'],
    [
      "items",
      "annotation-color",
      "does-not-contain",
      "red",
      '!hasColor("red")',
    ],
    [
      "attachments",
      "annotation-color",
      "contains-any",
      ["red", "yellow"],
      'hasColor("red", "yellow")',
    ],
    [
      "items",
      "year",
      "between",
      ["2015", "2019"],
      "(date.year >= 2015 && date.year <= 2019)",
    ],
    [
      "annotations",
      "year",
      "between",
      ["2015", "2019"],
      "(item.date.year >= 2015 && item.date.year <= 2019)",
    ],
    [
      "items",
      "year",
      "not-between",
      ["2019", "2021"],
      "!(date.year >= 2019 && date.year <= 2021)",
    ],
    ["items", "year", "not-on-or-after", "2022", "!(date.year >= 2022)"],
    [
      "attachments",
      "year",
      "not-on-or-before",
      "1990",
      "!(item.date.year <= 1990)",
    ],
    ["annotations", "color", "is-not", "red", 'colorName != "red"'],
    ["items", "item-type", "is-not", "book", 'itemType != "book"'],
    ["items", "match-color", "is", "red", 'match.colorName == "red"'],
    ["attachments", "match-color", "is-not", "red", 'match.colorName != "red"'],
    ["items", "match-tags", "contains", "x", 'match.tags.contains("x")'],
    [
      "items",
      "match-tags",
      "does-not-contain",
      "x",
      '!match.tags.contains("x")',
    ],
    [
      "attachments",
      "match-tags",
      "contains-any",
      ["x", "y"],
      'match.tags.containsAny("x", "y")',
    ],
    [
      "items",
      "match-tags",
      "does-not-contain-any",
      ["x", "y"],
      '!match.tags.containsAny("x", "y")',
    ],
    ["items", "field:match.color", "is", "#ff6666", 'match.color == "#ff6666"'],
    [
      "attachments",
      "field:match.color",
      "is-not",
      "#ff6666",
      'match.color != "#ff6666"',
    ],
  ];

  it.each(
    CASES.map(([dataset, kind, operator, value, text]) => ({
      dataset,
      kind,
      operator,
      value,
      text,
    })),
  )(
    "writes on $dataset the row $kind $operator $value as $text, and reads it back to the same row",
    ({ dataset, kind, operator, value, text }) => {
      const fields = filterFields(dataset, { search: true });
      const row = {
        kind,
        operator,
        value: typeof value === "string" ? value : "",
        values: typeof value === "string" ? [] : [...value],
      };
      expect(formatFilterRow(row, fields)).toBe(text);
      expect(parseFilterRow(text, fields)).toEqual(row);
    },
  );

  it("writes every operator of each new field, and reads it back to the same row", () => {
    for (const dataset of ["items", "attachments", "annotations"] as const) {
      const fields = filterFields(dataset, { search: true });
      for (const field of fields.filter(({ kind }) =>
        [
          "author",
          "tag-line",
          "annotation-color",
          "match-color",
          "match-tags",
          "field:match.color",
          "year",
        ].includes(kind),
      ))
        for (const operator of filterOperators(field)) {
          const values =
            operator === "between" || operator === "not-between"
              ? ["1990", "2000"]
              : operator === "contains-any" ||
                  operator === "does-not-contain-any"
                ? ["a", "b"]
                : operator === "is-any-of" && field.type === "number"
                  ? ["1990", "2000"]
                  : operator === "is-any-of"
                    ? ["a", "b"]
                    : [];
          const row = {
            kind: field.kind,
            operator,
            value:
              values.length > 0 ? "" : field.type === "number" ? "2000" : "a",
            values,
          };
          const text = formatFilterRow(row, fields)!;
          expect(parseFilterRow(text, fields), text).toEqual(row);
          expect(formatFilterRow(parseFilterRow(text, fields)!, fields)).toBe(
            text,
          );
        }
    }
  });

  it("offers the conditions on the match only with a search, and not on Annotations, where the row is the match", () => {
    const kinds = (dataset: "items" | "annotations", search: boolean) =>
      filterFields(dataset, { search })
        .map(({ kind }) => kind)
        .filter((kind) => kind.startsWith("match-"));
    expect(kinds("items", true)).toEqual(["match-color", "match-tags"]);
    expect(
      filterFields("items", { search: true }).map(({ path }) => path),
    ).toContain("match.color");
    expect(kinds("items", false)).toEqual([]);
    expect(kinds("annotations", true)).toEqual([]);
    expect(
      parseFilterRow('match.colorName == "red"', filterFields("items")),
    ).toBeNull();
  });

  it.each([
    'match.tags.containsAll("x", "y")',
    "match.tags.isEmpty()",
    '!creators.named("a", "b")',
    '!tags.containsAny("a", "b")',
    'match.color.icontains("ff")',
    "hasTag()",
    "hasTag(title)",
    "date.year <= 2019 && date.year >= 2015",
    "date.year >= 2015 && dateAdded.year <= 2019",
    'annotations.filter(value.colorName == "red" && (value.tags.contains("x") || tags.contains("x"))).length > 0',
  ])("keeps %s as an expression", (text) => {
    expect(
      parseFilterRow(text, filterFields("items", { search: true })),
    ).toBeNull();
  });

  it("reads creators.contains as a row of the creators list, not of the author", () => {
    expect(
      parseFilterRow(
        'creators.contains("Ada Lovelace")',
        filterFields("items"),
      ),
    ).toMatchObject({ kind: "creators", operator: "contains" });
  });

  it("offers the value that a row holds as a choice when the list does not have it, such as a hex color", () => {
    const colors = [
      ["red", "Red"],
      ["yellow", "Yellow"],
    ] as const;
    expect(withHeldChoice(colors, "#ff6666")).toEqual([
      ...colors,
      ["#ff6666", "#ff6666"],
    ]);
    expect(withHeldChoice(colors, "red")).toEqual(colors);
    expect(withHeldChoice(colors, "")).toEqual(colors);
  });

  it("reads a span of years with no parentheses as the between row, and writes it in parentheses", () => {
    const fields = filterFields("items");
    const row = parseFilterRow(
      "date.year >= 2015 && date.year <= 2019",
      fields,
    );
    expect(row).toEqual({
      kind: "year",
      operator: "between",
      value: "",
      values: ["2015", "2019"],
    });
    expect(formatFilterRow(row!, fields)).toBe(
      "(date.year >= 2015 && date.year <= 2019)",
    );
  });

  it("writes a span in the wrong order in the right order, as the search does for year:2019..2015", () => {
    const fields = filterFields("items");
    for (const [operator, text] of [
      ["between", "(date.year >= 2015 && date.year <= 2019)"],
      ["not-between", "!(date.year >= 2015 && date.year <= 2019)"],
    ] as const)
      expect(
        formatFilterRow(
          { kind: "year", operator, value: "", values: ["2019", "2015"] },
          fields,
        ),
      ).toBe(text);
  });

  it("starts a between row from the value of the row before it, and goes back to it", () => {
    const year = filterFields("items").find(({ kind }) => kind === "year")!;
    const row = {
      ...freshFilterRow(year),
      operator: "on-or-after" as const,
      value: "2015",
    };
    const between = withOperator(row, "between");
    expect(between).toEqual({ ...row, operator: "between", values: ["2015"] });
    expect(formatFilterRow(between, filterFields("items"))).toBeNull();
    expect(
      withOperator({ ...between, values: ["2015", "2019"] }, "is"),
    ).toEqual({
      ...row,
      operator: "is",
      values: ["2015", "2019"],
    });
  });
});

describe("the lists of the search as rows", () => {
  type Case = readonly [
    dataset: "items" | "attachments" | "annotations",
    kind: FilterFieldKind,
    operator: FilterOperator,
    values: readonly string[],
    text: string,
  ];
  const CASES: readonly Case[] = [
    [
      "items",
      "year",
      "is-any-of",
      ["2019", "2020"],
      "(date.year == 2019 || date.year == 2020)",
    ],
    [
      "attachments",
      "year",
      "is-any-of",
      ["2019", "2020"],
      "(item.date.year == 2019 || item.date.year == 2020)",
    ],
    [
      "items",
      "item-type",
      "is-any-of",
      ["book", "report"],
      '(itemType == "book" || itemType == "report")',
    ],
    [
      "annotations",
      "item-type",
      "is-any-of",
      ["book", "report"],
      '(item.itemType == "book" || item.itemType == "report")',
    ],
    [
      "items",
      "library",
      "is-any-of",
      ["personal", "group:4815"],
      '(library == "personal" || library == "group:4815")',
    ],
    [
      "attachments",
      "file-type",
      "is-any-of",
      ["pdf", "web"],
      '(fileType == "pdf" || fileType == "web")',
    ],
    [
      "annotations",
      "color",
      "is-any-of",
      ["red", "yellow"],
      '(colorName == "red" || colorName == "yellow")',
    ],
    [
      "annotations",
      "field:color",
      "is-any-of",
      ["#ff6666", "#ffd400"],
      '(color == "#ff6666" || color == "#ffd400")',
    ],
    [
      "items",
      "match-color",
      "is-any-of",
      ["red", "yellow"],
      '(match.colorName == "red" || match.colorName == "yellow")',
    ],
    [
      "attachments",
      "field:match.color",
      "is-any-of",
      ["#ff6666", "#ffd400"],
      '(match.color == "#ff6666" || match.color == "#ffd400")',
    ],
    [
      "items",
      "collection",
      "within-any-of",
      ["Methods", "Teaching/Methods", "Thesis/Methods"],
      '(collections.within("Methods") || collections.within("Teaching/Methods") || collections.within("Thesis/Methods"))',
    ],
    [
      "attachments",
      "collection",
      "within-any-of",
      ["Thesis", "Teaching"],
      '(item.collections.within("Thesis") || item.collections.within("Teaching"))',
    ],
    [
      "annotations",
      "collection",
      "within-any-of",
      ["Thesis", "Teaching"],
      '(item.collections.within("Thesis") || item.collections.within("Teaching"))',
    ],
  ];

  it.each(
    CASES.map(([dataset, kind, operator, values, text]) => ({
      dataset,
      kind,
      operator,
      values,
      text,
    })),
  )(
    "reads $text on $dataset as the row $kind $operator, which writes the same text",
    ({ dataset, kind, operator, values, text }) => {
      const fields = filterFields(dataset, { search: true });
      const row = { kind, operator, value: "", values: [...values] };
      expect(parseFilterRow(text, fields)).toEqual(row);
      expect(formatFilterRow(row, fields)).toBe(text);
    },
  );

  it("writes a list of one value as the is or within row writes it", () => {
    const fields = filterFields("items");
    const one = (kind: FilterFieldKind, operator: FilterOperator) =>
      formatFilterRow({ kind, operator, value: "", values: ["2019"] }, fields);
    expect(one("year", "is-any-of")).toBe("date.year == 2019");
    expect(one("collection", "within-any-of")).toBe(
      'collections.within("2019")',
    );
  });

  it("reads a list in nested groups as one row", () => {
    expect(
      parseFilterRow(
        '((collections.within("Methods") || collections.within("Thesis/Methods")) || collections.within("old"))',
        filterFields("items"),
      ),
    ).toEqual({
      kind: "collection",
      operator: "within-any-of",
      value: "",
      values: ["Methods", "Thesis/Methods", "old"],
    });
  });

  it.each([
    '(colorName == "red" || color == "#ff6666")',
    "(item.date.year == 2019 || (item.date.year >= 2020 && item.date.year <= 2021))",
    '!(item.collections.within("Thesis") || item.collections.within("Teaching"))',
    '!(item.itemType == "book" || item.itemType == "report")',
    '(item.itemType == "book" || item.date.year == 2019)',
    '(item.itemType == "book" || item.itemType != "report")',
    '(item.collections.within("Thesis") || item.collections.contains("Teaching"))',
    "(item.date.year == 2019 || item.date.year == date.year)",
  ])("keeps %s as code", (text) => {
    expect(parseFilterRow(text, filterFields("annotations"))).toBeNull();
  });
});
