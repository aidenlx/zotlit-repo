import { describe, expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import chinesePack from "@zotlit/plugin-messages/zh-CN.json";

import type { FaultView, SearchFault } from "./fault.ts";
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
  it("marks each value that does not exist, also in a list and in quotes, and says the first one", () => {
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
      ]),
      invalid: false,
    });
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
    const fault: SearchFault = {
      text,
      message:
        'The part "memory OR tag:x" of the search joins a word and a condition with OR.',
      hint: "Join only words.",
      form: "word-or-condition",
      span: { from: 0, to: 15 },
    };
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
      ["Reads OR as (memory or attention)"],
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
      ["Reads OR as (tag a or b), (memory or attention)"],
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
      ["Reads OR as (learning or memory), (tag x or y)"],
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
      ["Reads OR as (“self attention” or transformer)"],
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
      ["Reads OR as (year 2019 or 2020 or 2022)"],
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
      [],
    ],
  ])(
    "restates only the OR groups of %j as the engine read them, in the order of the text",
    (text, search, lines) => {
      expect(searchField(text, reading(text, search), NONE).status).toEqual(
        shown(lines.map((line) => ({ kind: "reading", text: line }))),
      );
    },
  );

  it("restates the OR groups in the language of the UI", () => {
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
            text: "Reads OR as (memory or attention), (tag a or b)",
          },
        ]),
        shown([
          {
            kind: "reading",
            text: "OR 读作：（memory 或 attention），（标签 a 或 b）",
          },
        ]),
      ]);
    } finally {
      runtime.reset();
    }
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
