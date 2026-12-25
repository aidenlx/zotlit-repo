import type { SearchReading } from "#core/search-input/field.ts";
import { describe, expect, it } from "vitest";

import type { FilterTree } from "@zotlit/filter-expression";
import type { QuerySearch } from "@zotlit/item-query";

import { parseQueryFile, serializeQueryFile } from "./query-file.ts";
import type { TypedSearch } from "./typed-search.ts";
import {
  acceptSearch,
  dropSearch,
  endWait,
  enterSearch,
  isUnsaved,
  savedSearch,
  searchedView,
  withSearch,
} from "./typed-search.ts";

const fileOf = (more: string, shared = "") =>
  parseQueryFile(
    `${shared}views:\n  - type: table\n    name: Papers\n    from: items\n${more}`,
  );

const filtersOf = (rows: readonly FilterTree[], indent = "") =>
  rows.length === 0
    ? ""
    : `${indent}filters:\n${indent}  and:\n${rows
        .map((row) => `${indent}    - ${JSON.stringify(row)}\n`)
        .join("")}`;

const rowsFile = (
  rows: readonly FilterTree[],
  more = "",
  allViews: readonly string[] = [],
) => fileOf(more + filtersOf(rows, "    "), filtersOf(allViews));

const YELLOW_A =
  'annotations.filter(value.colorName == "yellow" && (value.tags.contains("a") || value.attachment.tags.contains("a") || tags.contains("a"))).length > 0';

const tag = { key: "tag", value: "", excluded: false } as const;

const answerOf = (
  text: string,
  read: Pick<QuerySearch, "filter" | "rest"> &
    Partial<Pick<QuerySearch, "conditions">>,
): SearchReading => ({
  text,
  search: { terms: [], conditions: [[tag]], hints: [], indexes: [], ...read },
});

const accepted = (
  file: ReturnType<typeof fileOf>,
  text: string,
  answer: SearchReading | null,
) => {
  const result = acceptSearch(file, 0, { text, answer });
  if (result._tag !== "Written") return result._tag;
  const { search, filters } = parseQueryFile(serializeQueryFile(result.file))
    .views[0]!;
  return { search, filters };
};

describe("acceptSearch", () => {
  const WORDS_AND_TWO = answerOf("memory color:red author:Posner", {
    filter: 'match.colorName == "red" && creators.named("Posner")',
    rest: "memory",
  });

  it.each([
    {
      name: "keeps words as they are typed, in place of the old search",
      file: fileOf("    search: old\n"),
      text: " memory OR (attention OR focus) ",
      answer: null,
      expected: {
        search: "memory OR (attention OR focus)",
        filters: undefined,
      },
    },
    {
      name: "leaves no search in the file for an empty text",
      file: fileOf("    search: old\n"),
      text: " ",
      answer: null,
      expected: { search: undefined, filters: undefined },
    },
    {
      name: "moves each condition to a row after the rows of the view",
      file: fileOf(
        '    filters:\n      and:\n        - title.icontains("a")\n',
      ),
      text: WORDS_AND_TWO.text,
      answer: WORDS_AND_TWO,
      expected: {
        search: "memory",
        filters: {
          and: [
            'title.icontains("a")',
            'match.colorName == "red"',
            'creators.named("Posner")',
          ],
        },
      },
    },
    {
      name: "keeps an or group whole beside the new rows",
      file: fileOf("    filters:\n      or:\n        - a\n        - b\n"),
      text: WORDS_AND_TWO.text,
      answer: WORDS_AND_TWO,
      expected: {
        search: "memory",
        filters: {
          and: [
            { or: ["a", "b"] },
            'match.colorName == "red"',
            'creators.named("Posner")',
          ],
        },
      },
    },
    {
      name: "adds no row that the view or all views have",
      file: fileOf(
        '    filters:\n      and:\n        - match.colorName == "red"\n',
        'filters:\n  and:\n    - creators.named("Posner")\n',
      ),
      text: WORDS_AND_TWO.text,
      answer: WORDS_AND_TWO,
      expected: {
        search: "memory",
        filters: { and: ['match.colorName == "red"'] },
      },
    },
    {
      name: "holds a value that the library does not have",
      file: fileOf(""),
      text: "tag:nope",
      answer: answerOf("tag:nope", {
        filter: 'hasTag("nope")',
        rest: null,
        conditions: [[{ ...tag, unknown: true }]],
      }),
      expected: "Held",
    },
    {
      name: "moves a group with one value that the library has",
      file: fileOf(""),
      text: "tag:a OR tag:nope",
      answer: answerOf("tag:a OR tag:nope", {
        filter: 'hasTag("a", "nope")',
        rest: null,
        conditions: [[tag, { ...tag, unknown: true }]],
      }),
      expected: {
        search: undefined,
        filters: { and: ['hasTag("a", "nope")'] },
      },
    },
    {
      name: "keeps a text with a citation whole, for the papers that cite it later",
      file: fileOf(""),
      text: "memory tag:a cites:miller1956",
      answer: answerOf("memory tag:a cites:miller1956", {
        filter: 'hasTag("a") && ["AB12CD34"].contains(indexedKey)',
        rest: "memory",
        conditions: [[tag], [{ ...tag, key: "cites" }]],
      }),
      expected: { search: "memory tag:a cites:miller1956", filters: undefined },
    },
    {
      name: "holds a text with a fault",
      file: fileOf(""),
      text: "year:soon",
      answer: null,
      expected: "Held",
    },
    {
      name: "waits for the answer of this text",
      file: fileOf(""),
      text: "author:Posner",
      answer: WORDS_AND_TWO,
      expected: "Unanswered",
    },
  ])("$name", ({ file, text, answer, expected }) => {
    expect(accepted(file, text, answer)).toEqual(expected);
  });
});

describe("acceptSearch of a color or a tag beside those of the view", () => {
  const YELLOW = 'hasColor("yellow")';
  const A = 'hasTag("a")';
  const YELLOW_A_B = YELLOW_A.replace(
    /\)\.length > 0$/u,
    ' && (value.tags.contains("b") || value.attachment.tags.contains("b") || tags.contains("b"))).length > 0',
  );
  const RED = 'hasColor("red")';
  const RED_A = YELLOW_A.replace("yellow", "red");
  const YELLOW_RED_A = YELLOW_A.replace(
    'value.colorName == "yellow"',
    '(value.colorName == "yellow" || value.colorName == "red")',
  );
  const YEARS =
    "(date.year == 2014 || (date.year >= 2016 && date.year <= 2018))";
  const YEARS_GROUP = {
    or: ["date.year == 2014", "(date.year >= 2016 && date.year <= 2018)"],
  };
  const NOTE =
    'annotations.filter(value.colorName == "yellow" && value.type == "note").length > 0';

  it.each([
    { name: "a tag after a color", rows: [YELLOW], added: A, is: [YELLOW_A] },
    { name: "a color after a tag", rows: [A], added: YELLOW, is: [YELLOW_A] },
    {
      name: "a tag after a group",
      rows: ["x", YELLOW_A, "y"],
      added: 'hasTag("b")',
      is: ["x", YELLOW_A_B, "y"],
    },
    {
      name: "a tag that the group has",
      rows: [YELLOW_A],
      added: A,
      is: [YELLOW_A],
    },
    {
      name: "a second color",
      rows: ["x", YELLOW, "y"],
      added: RED,
      is: ["x", 'hasColor("yellow", "red")', "y"],
    },
    {
      name: "a color that the view has beside another",
      rows: ['hasColor("yellow", "red")'],
      added: YELLOW,
      is: ['hasColor("yellow", "red")'],
    },
    {
      name: "a second color after a group",
      rows: [YELLOW_A],
      added: RED,
      is: [YELLOW_RED_A],
    },
    {
      name: "a second color and a tag after a color",
      rows: [YELLOW],
      added: RED_A,
      is: [YELLOW_RED_A],
    },
    {
      name: "a tag after two rows of the same colors in another order",
      rows: ['hasColor("yellow", "red")', 'hasColor("red", "yellow")'],
      added: A,
      is: [YELLOW_RED_A],
    },
    {
      name: "a third color, after two that a person set apart",
      rows: [YELLOW, RED],
      added: 'hasColor("blue")',
      is: [YELLOW, RED, 'hasColor("blue")'],
    },
    {
      name: "a second year",
      rows: ["date.year == 2019"],
      added: "date.year == 2020",
      is: ["(date.year == 2019 || date.year == 2020)"],
    },
    {
      name: "a year in a span that a person set",
      rows: ["date.year >= 2016"],
      added: "date.year == 2020",
      is: ["date.year >= 2016", "date.year == 2020"],
    },
    {
      name: "a year or a span of years, which no one row holds",
      rows: ["x"],
      added: YEARS,
      is: ["x", YEARS_GROUP],
    },
    {
      name: "a group of years that the view has",
      rows: [YEARS_GROUP, "x"],
      added: YEARS,
      is: [YEARS_GROUP, "x"],
    },
    {
      name: "a tag after a group with another condition",
      rows: [NOTE],
      added: A,
      is: [NOTE, A],
    },
    {
      name: "an excluded tag",
      rows: [YELLOW],
      added: '!hasTag("a")',
      is: [YELLOW, '!hasTag("a")'],
    },
    {
      name: "another condition, after a color and a tag that a person set apart",
      rows: [YELLOW, A],
      added: "date.year == 2019",
      is: [YELLOW, A, "date.year == 2019"],
    },
  ])("$name", ({ rows, added, is }) => {
    const answer = answerOf("typed:x", { filter: added, rest: null });
    const text = "tag:x";
    expect(accepted(rowsFile(rows), text, { ...answer, text })).toEqual({
      search: undefined,
      filters: { and: is },
    });
  });

  it.each([
    { name: "a tag beside a color", all: [YELLOW], added: A, is: [YELLOW_A] },
    { name: "a color beside a tag", all: [A], added: YELLOW, is: [YELLOW_A] },
    {
      name: "the color itself, after a tag of the view",
      all: [YELLOW],
      rows: [A],
      added: YELLOW,
      is: [YELLOW_A],
    },
    {
      name: "a tag beside a tag",
      all: ['hasTag("b")'],
      added: A,
      is: [A],
    },
    {
      name: "a second color, which cannot take the color of all views away",
      all: [YELLOW],
      added: RED,
      is: [RED],
    },
    {
      name: "a tag beside two colors that a person set apart",
      all: [YELLOW, RED],
      added: A,
      is: [A],
    },
    {
      name: "a tag with a word",
      all: [YELLOW, 'hasTag("b")', "x"],
      added: 'match.tags.contains("a")',
      rest: "memory",
      is: [
        'match.tags.contains("a")',
        'match.colorName == "yellow"',
        'match.tags.contains("b")',
      ],
    },
  ])(
    "all views have the conditions: $name",
    ({ all, rows = [], added, rest = null, is }) => {
      const text = "tag:x";
      const answer = answerOf(text, { filter: added, rest });
      const file = rowsFile(rows, "", all);
      expect(accepted(file, text, answer)).toEqual({
        search: rest ?? undefined,
        filters: { and: is },
      });
    },
  );

  it.each([
    {
      name: "a color",
      from: "items",
      rows: ['match.colorName == "yellow"'],
      added: 'match.colorName == "red"',
      is: '(match.colorName == "yellow" || match.colorName == "red")',
    },
    {
      name: "a color of annotations",
      from: "annotations",
      rows: ['colorName == "yellow"'],
      added: 'colorName == "red"',
      is: '(colorName == "yellow" || colorName == "red")',
    },
  ])(
    "keeps one row for $name and a second one with a word",
    ({ from, rows, added, is }) => {
      const text = "memory color:red";
      const file = parseQueryFile(
        `views:\n  - type: table\n    name: Papers\n    from: ${from}\n    search: memory\n${filtersOf(rows, "    ")}`,
      );
      expect(
        accepted(file, text, answerOf(text, { filter: added, rest: "memory" })),
      ).toEqual({ search: "memory", filters: { and: [is] } });
    },
  );
});

describe("withSearch", () => {
  const withRows = (rows: readonly string[]) =>
    rowsFile(rows, "    search: memory\n");
  const LAST_WORD: readonly (readonly [string, string])[] = [
    ['match.colorName == "red"', 'hasColor("red")'],
    [
      '(match.colorName == "red" || match.colorName == "blue")',
      'hasColor("red", "blue")',
    ],
    ['match.color == "#ff6666"', 'hasColor("#ff6666")'],
    ['match.colorName != "red"', '!hasColor("red")'],
    ['match.tags.contains("a")', 'hasTag("a")'],
    ['!match.tags.containsAny("a", "b")', '!hasTag("a", "b")'],
    ['title.icontains("a")', 'title.icontains("a")'],
  ];

  it.each(LAST_WORD)(
    "writes %s as %s when the last word goes",
    (before, after) => {
      const file = withRows([before]);
      expect(withSearch(file, 0, "attention").views[0]!.filters).toEqual(
        file.views[0]!.filters,
      );
      expect(withSearch(file, 0, "").views[0]!.filters).toEqual({
        and: [after],
      });
    },
  );

  it("keeps a color and the tags of the match on one annotation when the last word goes", () => {
    const file = withRows([
      'match.tags.contains("a")',
      'title.icontains("a")',
      'match.colorName != "red"',
      'match.colorName == "yellow"',
      'match.tags.containsAny("b", "c")',
    ]);
    expect(withSearch(file, 0, "").views[0]!.filters).toEqual({
      and: [
        'annotations.filter(value.colorName == "yellow" && (value.tags.contains("a") || value.attachment.tags.contains("a") || tags.contains("a")) && (value.tags.containsAny("b", "c") || value.attachment.tags.containsAny("b", "c") || tags.containsAny("b", "c"))).length > 0',
        'title.icontains("a")',
        '!hasColor("red")',
      ],
    });
  });

  it("keeps two tags of the match as two conditions when the last word goes", () => {
    const file = withRows([
      'match.tags.contains("a")',
      'match.tags.contains("b")',
    ]);
    expect(withSearch(file, 0, "").views[0]!.filters).toEqual({
      and: ['hasTag("a")', 'hasTag("b")'],
    });
  });

  it("keeps one row for a condition of the paper and the same one of the match", () => {
    const file = withRows(['hasTag("a")', 'match.tags.contains("a")']);
    expect(withSearch(file, 0, "").views[0]!.filters).toEqual({
      and: ['hasTag("a")'],
    });
  });

  it.each([
    [['match.colorName == "yellow"']],
    [['match.color == "#ff6666"']],
    [['match.colorName != "red"', 'match.tags.contains("a")']],
    [['match.colorName == "yellow"', 'match.tags.contains("a")', "x"]],
  ])("gives back %j when a word comes again", (rows) => {
    const cleared = withSearch(withRows(rows), 0, "");
    expect(withSearch(cleared, 0, "memory").views[0]!.filters).toEqual({
      and: rows,
    });
  });

  it.each([
    [['hasColor("yellow")', "x"]],
    [[YELLOW_A]],
    [['hasColor("yellow")', 'hasTag("a")']],
    [['hasColor("yellow", "#ff6666")']],
    [['annotations.filter(value.type == "note").length > 0']],
  ])("gives back %j when a word comes and goes", (rows) => {
    const searched = withSearch(rowsFile(rows), 0, "memory");
    expect(withSearch(searched, 0, "").views[0]!.filters).toEqual({
      and: rows,
    });
  });

  it("keeps a color and a tag that a person set apart when a word comes", () => {
    const rows = ['hasColor("yellow")', 'hasTag("a")'];
    expect(withSearch(rowsFile(rows), 0, "memory").views[0]!.filters).toEqual({
      and: rows,
    });
  });

  it("keeps an or group when the last word goes", () => {
    const group = fileOf("    filters:\n      or:\n        - a\n        - b\n");
    expect(withSearch(group, 0, "").views[0]!.filters).toEqual({
      or: ["a", "b"],
    });
  });
});

describe("searchedView", () => {
  const YELLOW = 'hasColor("yellow")';
  const RED = answerOf("color:red", { filter: 'hasColor("red")', rest: null });
  const POSNER = answerOf("author:Posner", {
    filter: 'creators.named("Posner")',
    rest: null,
  });

  it.each([
    {
      name: "keeps the text whole before its answer",
      rows: [YELLOW],
      text: RED.text,
      answer: POSNER,
      search: RED.text,
      and: [YELLOW],
    },
    {
      name: "keeps the text whole when its conditions stand beside the rows",
      rows: [YELLOW],
      text: POSNER.text,
      answer: POSNER,
      search: POSNER.text,
      and: [YELLOW],
    },
    {
      name: "is the view that Enter writes when a condition joins a row",
      rows: [YELLOW],
      text: RED.text,
      answer: RED,
      search: undefined,
      and: ['hasColor("yellow", "red")'],
    },
    {
      name: "is the view that Enter writes when a condition joins one of all views",
      rows: [],
      allViews: ['hasTag("a")'],
      text: "color:yellow",
      answer: answerOf("color:yellow", { filter: YELLOW, rest: null }),
      search: undefined,
      and: [YELLOW_A],
    },
  ])("$name", ({ rows, allViews = [], text, answer, search, and }) => {
    const view = searchedView(rowsFile(rows, "", allViews), 0, {
      text,
      answer,
    });
    expect({ search: view.search, filters: view.filters }).toEqual({
      search,
      filters: { and },
    });
  });
});

describe("a typed search", () => {
  const file = fileOf("    search: old\n");
  const saved = file.views[0]!;
  const typedOf = (text: string, entered = false): TypedSearch => ({
    text,
    runs: text,
    answer: null,
    view: saved,
    entered,
  });

  const savedTag = fileOf("    search: tag:a\n");

  it.each([
    {
      name: "saves words",
      entered: typedOf("new"),
      typed: null,
      search: "new",
    },
    {
      name: "keeps a text with a fault in the field",
      entered: typedOf("year:soon"),
      typed: typedOf("year:soon"),
      search: null,
    },
    {
      name: "keeps a condition until its answer",
      entered: typedOf("tag:a"),
      typed: typedOf("tag:a", true),
      search: null,
    },
    {
      name: "keeps a saved condition until the answer to the text that the view runs",
      file: savedTag,
      entered: savedSearch(savedTag.views[0]!, null),
      typed: { ...typedOf("tag:a", true), view: savedTag.views[0]! },
      search: null,
    },
    {
      name: "keeps a condition unsaved in a view that gives no answer",
      answers: false,
      entered: typedOf("tag:a"),
      typed: typedOf("tag:a"),
      search: null,
    },
    {
      name: "keeps words unsaved in a view that gives no answer",
      answers: false,
      entered: typedOf("new"),
      typed: typedOf("new"),
      search: null,
    },
    {
      name: "removes the search in a view that gives no answer",
      answers: false,
      entered: typedOf(""),
      typed: null,
      search: null,
    },
  ])(
    "$name on Enter",
    ({ file: from = file, answers = true, entered, typed, search }) => {
      const next = enterSearch(from, 0, { typed: entered, answers });
      expect(next.typed).toEqual(typed);
      expect(next.file?.views[0]!.search ?? null).toBe(search);
    },
  );

  it("drops a text on Escape, and keeps one that waits for its answer to be saved", () => {
    expect(dropSearch(typedOf("tag:a"))).toBeNull();
    const waits = typedOf("tag:a", true);
    expect(dropSearch(waits)).toBe(waits);
  });

  it("is unsaved, and goes on Escape, after the wait for its answer ends", () => {
    const ended = endWait(typedOf("tag:a", true));
    expect(isUnsaved(ended, saved)).toBe(true);
    expect(dropSearch(ended)).toBeNull();
  });

  it.each([
    { typed: null, unsaved: false },
    { typed: typedOf("new"), unsaved: true },
    { typed: typedOf(""), unsaved: true },
    { typed: typedOf("old "), unsaved: false },
    { typed: typedOf("new", true), unsaved: false },
  ])("is unsaved ($unsaved) for $typed.text", ({ typed, unsaved }) => {
    expect(isUnsaved(typed, saved)).toBe(unsaved);
  });
});
