import { describe, expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import chinesePack from "@zotlit/plugin-messages/zh-CN.json";

import type { FaultView } from "./fault.ts";
import { searchFault } from "./fault.ts";
import type { FieldMark, SearchReading, Status, StatusLine } from "./field.ts";
import { searchField, textMarks } from "./field.ts";

const NONE: FaultView = { _tag: "None" };

const shown = (lines: readonly StatusLine[]): Status => ({
  _tag: "Shown",
  lines,
});

const answer = (search: Partial<QuerySearch>): QuerySearch => ({
  terms: [],
  conditions: [],
  filter: null,
  rest: null,
  hints: [],
  indexes: [],
  ...search,
});

const word = (text: string, excluded = false) => ({
  text,
  quoted: false,
  excluded,
});

const reading = (
  text: string,
  search: Partial<QuerySearch>,
): SearchReading => ({
  text,
  search: answer(search),
});

const marked = (text: string, { from, to, kind }: FieldMark) => ({
  kind,
  text: text.slice(from, to),
});

describe("textMarks", () => {
  it("leaves out the part that the search does not read, which a fault marks", () => {
    const text = "memory OR tag:x";
    expect(textMarks(text).map((mark) => marked(text, mark))).toEqual([
      { kind: "word", text: "memory" },
      { kind: "or", text: "OR" },
      { kind: "key", text: "tag:" },
      { kind: "value", text: "x" },
    ]);
  });
});

describe("searchField", () => {
  it("marks each value that does not exist, also in a list and in quotes, and says the first three of them", () => {
    const text =
      'tag:metod color:red,purpel -type:"Book Sectio" tag:x tag:a,b memory';
    const field = searchField(
      text,
      reading(text, {
        terms: [[word("memory")]],
        conditions: [
          [{ key: "tag", value: "metod", excluded: false, unknown: true }],
          [
            { key: "color", value: "red", excluded: false },
            { key: "color", value: "purpel", excluded: false, unknown: true },
          ],
          [
            {
              key: "type",
              value: "Book Sectio",
              excluded: true,
              unknown: true,
            },
          ],
          [{ key: "tag", value: "x", excluded: false }],
          [{ key: "tag", value: "a,b", excluded: false, unknown: true }],
        ],
      }),
      NONE,
    );
    expect({
      marks: field.answerMarks.map((mark) => marked(text, mark)),
      status: field.status,
      invalid: field.invalid,
    }).toEqual({
      marks: [
        { kind: "unknown", text: "metod" },
        { kind: "unknown", text: "purpel" },
        { kind: "unknown", text: "Book Sectio" },
        { kind: "unknown", text: "a,b" },
      ],
      status: shown([
        { kind: "unknown", text: "No tag “metod” in your Zotero library." },
        { kind: "unknown", text: "“purpel” is not a highlight color." },
        { kind: "unknown", text: "“Book Sectio” is not an item type." },
        { kind: "unknown", text: "And 1 more value that does not exist." },
        { kind: "reading", text: "Reads as (color red or purpel)" },
      ]),
      invalid: false,
    });
  });

  it.each<[string, string[]]>([
    [
      "author:Zzzq tag:metod amber",
      [
        "No author “Zzzq” in your Zotero library.",
        "No tag “metod” in your Zotero library.",
      ],
    ],
    [
      "tag:metod author:Zzzq amber",
      [
        "No tag “metod” in your Zotero library.",
        "No author “Zzzq” in your Zotero library.",
      ],
    ],
    ["author:Zzzq amber", ["No author “Zzzq” in your Zotero library."]],
  ])(
    "says each value of %j that does not exist, in the order of the text",
    (text, lines) => {
      const field = searchField(
        text,
        reading(text, {
          terms: [[word("amber")]],
          conditions: [
            [{ key: "tag", value: "metod", excluded: false, unknown: true }],
            [{ key: "author", value: "Zzzq", excluded: false, unknown: true }],
          ],
        }),
        NONE,
      );
      expect(field.status).toEqual(
        shown(lines.map((line) => ({ kind: "unknown", text: line }))),
      );
    },
  );

  it("says the count of the values past the third that do not exist, in the language of the UI", () => {
    const text = "tag:a tag:b tag:c tag:d tag:e amber";
    const field = () =>
      searchField(
        text,
        reading(text, {
          terms: [[word("amber")]],
          conditions: ["a", "b", "c", "d", "e"].map((value) => [
            { key: "tag" as const, value, excluded: false, unknown: true },
          ]),
        }),
        NONE,
      ).status;
    const lines = (status: Status) =>
      status._tag === "Shown" ? status.lines.map(({ text }) => text) : [];
    const english = lines(field());
    try {
      runtime.install(chinesePack as Parameters<typeof runtime.install>[0]);
      expect([english, lines(field())]).toEqual([
        [
          "No tag “a” in your Zotero library.",
          "No tag “b” in your Zotero library.",
          "No tag “c” in your Zotero library.",
          "And 2 more values that do not exist.",
        ],
        [
          "Zotero 文库中没有标签“a”。",
          "Zotero 文库中没有标签“b”。",
          "Zotero 文库中没有标签“c”。",
          "还有 2 个值不存在。",
        ],
      ]);
    } finally {
      runtime.reset();
    }
  });

  it("does not mark an excluded value as unknown for an unknown value that is not excluded", () => {
    const text = "tag:metod -tag:metod";
    const field = searchField(
      text,
      reading(text, {
        conditions: [
          [{ key: "tag", value: "metod", excluded: false, unknown: true }],
          [{ key: "tag", value: "metod", excluded: true }],
        ],
      }),
      NONE,
    );
    expect(field.answerMarks.map((mark) => marked(text, mark))).toEqual([
      { kind: "unknown", text: "metod" },
    ]);
    expect(field.answerMarks[0]?.from).toBe(4);
  });

  it("keeps the last lines while the answer of the text is not there", () => {
    const text = "tag:metod memory";
    expect(
      searchField(
        text,
        reading("tag:metod memor", {
          conditions: [
            [{ key: "tag", value: "metod", excluded: false, unknown: true }],
          ],
        }),
        NONE,
      ),
    ).toEqual({
      answerMarks: [],
      status: { _tag: "Pending" },
      invalid: false,
    });
  });

  it("shows nothing under an empty field", () => {
    expect(searchField(" ", null, NONE)).toEqual({
      answerMarks: [],
      status: shown([]),
      invalid: false,
    });
  });

  it("marks the part of a fault that shows and names it", () => {
    const text = "memory OR tag:x attention";
    const fault = searchFault(text)!;
    const field = searchField(text, null, { _tag: "Shown", fault });
    expect({
      marks: field.answerMarks.map((mark) => marked(text, mark)),
      status: field.status,
      invalid: field.invalid,
    }).toEqual({
      marks: [{ kind: "fault", text: "memory OR tag:x" }],
      status: shown([
        {
          kind: "fault",
          text: m.search_input_form_word_or_condition({
            part: "memory OR tag:x",
          }),
        },
      ]),
      invalid: true,
    });
  });

  it("keeps the last lines while a fault waits", () => {
    expect(
      searchField("tag:theory OR ta", null, { _tag: "Waiting", showsIn: 500 }),
    ).toEqual({
      answerMarks: [],
      status: { _tag: "Pending" },
      invalid: false,
    });
  });

  it.each<[string, Partial<QuerySearch>, string[]]>([
    [
      "author:Posner memory OR attention",
      {
        terms: [[word("memory"), word("attention")]],
        conditions: [[{ key: "author", value: "Posner", excluded: false }]],
      },
      ["Reads as (memory or attention)"],
    ],
    [
      '(tag:a OR tag:b) -survey "self attention" (memory OR attention) -tag:c',
      {
        terms: [
          [word("survey", true)],
          [{ text: "self attention", quoted: true, excluded: false }],
          [word("memory"), word("attention")],
        ],
        conditions: [
          [
            { key: "tag", value: "a", excluded: false },
            { key: "tag", value: "b", excluded: false },
          ],
          [{ key: "tag", value: "c", excluded: true }],
        ],
      },
      ["Reads as (tag a or b), (memory or attention)"],
    ],
    [
      "deep learning OR memory year:2019 tag:x OR tag:y",
      {
        terms: [[word("deep")], [word("learning"), word("memory")]],
        conditions: [
          [{ key: "year", value: "2019", excluded: false }],
          [
            { key: "tag", value: "x", excluded: false },
            { key: "tag", value: "y", excluded: false },
          ],
        ],
      },
      ["Reads as (learning or memory), (tag x or y)"],
    ],
    [
      '"self attention" OR transformer',
      {
        terms: [
          [
            { text: "self attention", quoted: true, excluded: false },
            word("transformer"),
          ],
        ],
      },
      ["Reads as (“self attention” or transformer)"],
    ],
    [
      "year:2019,2020 OR year:2022 memory",
      {
        terms: [[word("memory")]],
        conditions: [
          [
            { key: "year", value: "2019", excluded: false },
            { key: "year", value: "2020", excluded: false },
            { key: "year", value: "2022", excluded: false },
          ],
        ],
      },
      ["Reads as (year 2019 or 2020 or 2022)"],
    ],
    [
      "memory attention year:2019,2020",
      {
        terms: [[word("memory")], [word("attention")]],
        conditions: [
          [
            { key: "year", value: "2019", excluded: false },
            { key: "year", value: "2020", excluded: false },
          ],
        ],
      },
      ["Reads as (year 2019 or 2020)"],
    ],
    [
      "type:book OR type:journalArticle type:thesis",
      {
        conditions: [
          [
            { key: "type", value: "book", excluded: false },
            { key: "type", value: "journalArticle", excluded: false },
            { key: "type", value: "thesis", excluded: false },
          ],
        ],
      },
      ["Reads as (item type book or journalArticle or thesis)"],
    ],
    [
      "type:thesis type:thesis type:book type:thesis",
      {
        conditions: [
          [
            { key: "type", value: "thesis", excluded: false },
            { key: "type", value: "thesis", excluded: false },
            { key: "type", value: "book", excluded: false },
            { key: "type", value: "thesis", excluded: false },
          ],
        ],
      },
      ["Reads as (item type thesis or book)"],
    ],
    [
      "type:book type:journalArticle",
      {
        conditions: [
          [
            { key: "type", value: "book", excluded: false },
            { key: "type", value: "journalArticle", excluded: false },
          ],
        ],
      },
      ["Reads as (item type book or journalArticle)"],
    ],
    [
      "type:book OR type:thesis memory OR attention",
      {
        terms: [[word("memory"), word("attention")]],
        conditions: [
          [
            { key: "type", value: "book", excluded: false },
            { key: "type", value: "thesis", excluded: false },
          ],
        ],
      },
      ["Reads as (item type book or thesis), (memory or attention)"],
    ],
    [
      "tag:a tag:b memory attention",
      {
        terms: [[word("memory")], [word("attention")]],
        conditions: [
          [{ key: "tag", value: "a", excluded: false }],
          [{ key: "tag", value: "b", excluded: false }],
        ],
      },
      [],
    ],
    [
      "((figure OR caption",
      { terms: [[word("((figure"), word("caption")]] },
      [],
    ],
  ])(
    "restates each group of more than one alternative of %j as the engine read it, in the order of the text",
    (text, search, lines) => {
      expect(searchField(text, reading(text, search), NONE).status).toEqual(
        shown(lines.map((line) => ({ kind: "reading", text: line }))),
      );
    },
  );

  it("restates the groups in the language of the UI", () => {
    const text = "author:Posner memory OR attention tag:a OR tag:b";
    const field = () =>
      searchField(
        text,
        reading(text, {
          terms: [[word("memory"), word("attention")]],
          conditions: [
            [{ key: "author", value: "Posner", excluded: false }],
            [
              { key: "tag", value: "a", excluded: false },
              { key: "tag", value: "b", excluded: false },
            ],
          ],
        }),
        NONE,
      ).status;
    const english = field();
    try {
      runtime.install(chinesePack as Parameters<typeof runtime.install>[0]);
      expect([english, field()]).toEqual([
        shown([
          {
            kind: "reading",
            text: "Reads as (memory or attention), (tag a or b)",
          },
        ]),
        shown([
          {
            kind: "reading",
            text: "读作：（memory 或 attention），（标签 a 或 b）",
          },
        ]),
      ]);
    } finally {
      runtime.reset();
    }
  });

  it("gives no reading line for a group that repeats one value", () => {
    const text = "type:thesis type:thesis memory OR memory";
    expect(
      searchField(
        text,
        reading(text, {
          terms: [[word("memory"), word("memory")]],
          conditions: [
            [
              { key: "type", value: "thesis", excluded: false },
              { key: "type", value: "thesis", excluded: false },
            ],
          ],
        }),
        NONE,
      ).status,
    ).toEqual(shown([]));
  });

  it("gives no reading line when each OR of the parentheses is left out", () => {
    const text = "(memory OR ) attention";
    expect(
      searchField(
        text,
        reading(text, {
          terms: [[word("memory")], [word("attention")]],
          hints: [{ kind: "skipped", text: "OR" }],
        }),
        NONE,
      ).status,
    ).toEqual(
      shown([
        { kind: "hint", text: "An OR with no word on one side is left out." },
      ]),
    );
  });

  it("says each hint of the answer, and that the search leaves out a symbol with no letter", () => {
    const text = "memory AND attention NOT x || y && z | w OR";
    expect(
      searchField(
        text,
        reading(text, {
          hints: [
            { kind: "operator", text: "AND" },
            { kind: "operator", text: "NOT" },
            { kind: "operator", text: "||" },
            { kind: "operator", text: "&&" },
            { kind: "operator", text: "|" },
            { kind: "skipped", text: "OR" },
          ],
        }),
        NONE,
      ).status,
    ).toEqual(
      shown([
        {
          kind: "hint",
          text: "AND is searched as a word. You do not need it, because every word must match.",
        },
        {
          kind: "hint",
          text: "NOT is searched as a word. To leave out the matches that have a word, put - before it, such as -survey.",
        },
        {
          kind: "hint",
          text: "|| is left out of the search. To find one of two words, write OR between them, such as memory OR attention.",
        },
        {
          kind: "hint",
          text: "&& is left out of the search. You do not need it, because every word must match.",
        },
        {
          kind: "hint",
          text: "| is left out of the search. To find one of two words, write OR between them, such as memory OR attention.",
        },
        { kind: "hint", text: "An OR with no word on one side is left out." },
      ]),
    );
  });
});
