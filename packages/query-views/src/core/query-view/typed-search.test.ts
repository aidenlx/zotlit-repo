import { describe, expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";

import { parseQueryFile, serializeQueryFile } from "./query-file.ts";
import { acceptSearch, withSearch } from "./typed-search.ts";

const fileOf = (more: string, shared = "") =>
  parseQueryFile(
    `${shared}views:\n  - type: table\n    name: Papers\n    from: items\n${more}`,
  );

const answerOf = (
  text: string,
  read: Pick<QuerySearch, "filter" | "rest"> & { unknown?: true },
) => ({
  text,
  search: {
    terms: [],
    conditions: [
      [
        {
          key: "tag" as const,
          value: "",
          excluded: false,
          ...(read.unknown && { unknown: read.unknown }),
        },
      ] as const,
    ],
    filter: read.filter,
    rest: read.rest,
    hints: [],
    indexes: [],
  },
});

const accepted = (
  file: ReturnType<typeof fileOf>,
  text: string,
  answer: ReturnType<typeof answerOf> | null = null,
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
        unknown: true,
      }),
      expected: "Held",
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

describe("withSearch", () => {
  it("writes the conditions on the match as conditions on the paper when the last word goes", () => {
    const file = fileOf(`    search: memory
    filters:
      and:
        - match.colorName == "red"
        - (match.colorName == "red" || match.colorName == "blue")
        - match.colorName != "red"
        - match.color == "#ff6666"
        - "!match.tags.containsAny(\\"a\\", \\"b\\")"
        - title.icontains("a")
`);
    expect(withSearch(file, 0, "attention").views[0]!.filters).toEqual(
      file.views[0]!.filters,
    );
    expect(withSearch(file, 0, "").views[0]).toMatchObject({
      filters: {
        and: [
          'hasColor("red")',
          'hasColor("red", "blue")',
          '!hasColor("red")',
          'hasColor("#ff6666")',
          '!hasTag("a", "b")',
          'title.icontains("a")',
        ],
      },
    });
  });
});
