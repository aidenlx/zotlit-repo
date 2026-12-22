import { describe, expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";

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

const words = (...texts: readonly string[]) => ({
  key: null,
  alternatives: texts.map((text) => ({ text, quoted: false })),
});

const group = (key: SearchKey, ...values: readonly string[]) => ({
  key,
  alternatives: words(...values).alternatives,
});

type Groups = Extract<StatusLine, { kind: "reading" }>["groups"];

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
  it("marks each value that does not exist, also in a list and in quotes, and says the first three of them, then the hints and the reading", () => {
    const text =
      'tag:metod color:red,purpel -type:"Book Sectio" tag:x tag:a,b AND memory';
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
        hints: [{ kind: "operator", text: "AND" }],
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
        { kind: "unknown", key: "tag", value: "metod" },
        { kind: "unknown", key: "color", value: "purpel" },
        { kind: "unknown", key: "type", value: "Book Sectio" },
        { kind: "unknown-more", count: 1 },
        { kind: "hint", hint: { kind: "operator", text: "AND" } },
        { kind: "reading", groups: [group("color", "red", "purpel")] },
      ]),
      invalid: false,
    });
  });

  it("says each value that does not exist in the order of the text", () => {
    const text = "author:Zzzq tag:metod amber";
    expect(
      searchField(
        text,
        reading(text, {
          terms: [[word("amber")]],
          conditions: [
            [{ key: "tag", value: "metod", excluded: false, unknown: true }],
            [{ key: "author", value: "Zzzq", excluded: false, unknown: true }],
          ],
        }),
        NONE,
      ).status,
    ).toEqual(
      shown([
        { kind: "unknown", key: "author", value: "Zzzq" },
        { kind: "unknown", key: "tag", value: "metod" },
      ]),
    );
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
          fault: {
            _tag: "Form",
            form: "word-or-condition",
            part: "memory OR tag:x",
          },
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

  it.each<[string, Partial<QuerySearch>, Groups]>([
    [
      'tag:c (tag:a OR tag:b) -survey "self attention" OR transformer',
      {
        terms: [
          [word("survey", true)],
          [
            { text: "self attention", quoted: true, excluded: false },
            word("transformer"),
          ],
        ],
        conditions: [
          [{ key: "tag", value: "c", excluded: false }],
          [
            { key: "tag", value: "a", excluded: false },
            { key: "tag", value: "b", excluded: false },
          ],
        ],
      },
      [
        group("tag", "a", "b"),
        {
          key: null,
          alternatives: [
            { text: "self attention", quoted: true },
            { text: "transformer", quoted: false },
          ],
        },
      ],
    ],
    [
      "learning OR memory year:2019,2020 OR year:2022",
      {
        terms: [[word("learning"), word("memory")]],
        conditions: [
          [
            { key: "year", value: "2019", excluded: false },
            { key: "year", value: "2020", excluded: false },
            { key: "year", value: "2022", excluded: false },
          ],
        ],
      },
      [words("learning", "memory"), group("year", "2019", "2020", "2022")],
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
      [group("type", "book", "journalArticle", "thesis")],
    ],
    [
      "type:thesis type:thesis type:book",
      {
        conditions: [
          [
            { key: "type", value: "thesis", excluded: false },
            { key: "type", value: "thesis", excluded: false },
            { key: "type", value: "book", excluded: false },
          ],
        ],
      },
      [group("type", "thesis", "book")],
    ],
    [
      "tag:a tag:b memory OR memory",
      {
        terms: [[word("memory"), word("memory")]],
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
    (text, search, groups) => {
      expect(searchField(text, reading(text, search), NONE).status).toEqual(
        shown(groups.length === 0 ? [] : [{ kind: "reading", groups }]),
      );
    },
  );
});
