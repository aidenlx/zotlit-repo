import { describe, expect, it } from "vitest";

import type { QuerySearch } from "@zotlit/item-query";

import { searchFault } from "./fault.ts";
import { searchField } from "./field.ts";
import type { SyntaxHint } from "./syntax-hint.ts";

const answer = (search: Partial<QuerySearch>): QuerySearch => ({
  terms: [],
  conditions: [],
  filter: null,
  rest: null,
  hints: [],
  indexes: [],
  ...search,
});

/** The field of a text whose answer is there. */
const read = (text: string, search: Partial<QuerySearch>) =>
  searchField(text, { text, search: answer(search) }, { _tag: "None" });

const condition = (
  key: QuerySearch["conditions"][number][number]["key"],
  value: string,
  over: Partial<QuerySearch["conditions"][number][number]> = {},
) => ({ key, value, excluded: false, ...over });

const unknown = { unknown: true } as const;

describe("searchField", () => {
  it("marks each value that does not exist at its place: in a list, in quotes, and not the same value that is excluded", () => {
    const text =
      'tag:metod -tag:metod color:red,purpel -type:"Book Sectio" tag:a,b';
    const { answerMarks } = read(text, {
      conditions: [
        [condition("tag", "metod", unknown)],
        [condition("tag", "metod", { excluded: true })],
        [condition("color", "red"), condition("color", "purpel", unknown)],
        [condition("type", "Book Sectio", { excluded: true, unknown: true })],
        [condition("tag", "a,b", unknown)],
      ],
    });
    expect(answerMarks).toEqual(
      ["metod", "purpel", "Book Sectio", "a,b"].map((value) => ({
        from: text.indexOf(value),
        to: text.indexOf(value) + value.length,
        kind: "unknown",
      })),
    );
  });

  it("gives the lines of a text from its fault or its own answer, and keeps the last lines until one is there", () => {
    const refused = "memory OR tag:x";
    expect({
      blank: searchField(" ", null, { _tag: "None" }).status,
      "the answer of an older text": searchField(
        "memory a",
        { text: "memory", search: answer({}) },
        { _tag: "None" },
      ).status,
      "a fault that waits": searchField(refused, null, {
        _tag: "Waiting",
        showsIn: 500,
      }).status,
      "a fault that shows": searchField(refused, null, {
        _tag: "Shown",
        fault: searchFault(refused)!,
      }).status,
      "values that do not exist": read(
        "author:Zzzq tag:metod type:boo color:purpel AND memory",
        {
          conditions: [
            [condition("tag", "metod", unknown)],
            [condition("author", "Zzzq", unknown)],
            [condition("type", "boo", unknown)],
            [condition("color", "purpel", unknown)],
          ],
          hints: [{ kind: "operator", text: "AND" }],
        },
      ).status,
      "groups of alternatives": read(
        'type:thesis type:thesis type:book tag:a "self attention" OR transformer',
        {
          terms: [
            [
              { text: "self attention", quoted: true, excluded: false },
              { text: "transformer", quoted: false, excluded: false },
            ],
          ],
          conditions: [
            [
              condition("type", "thesis"),
              condition("type", "thesis"),
              condition("type", "book"),
            ],
            [condition("tag", "a")],
          ],
        },
      ).status,
      "a group with an open parenthesis": read("((figure OR caption", {
        terms: [
          [
            { text: "((figure", quoted: false, excluded: false },
            { text: "caption", quoted: false, excluded: false },
          ],
        ],
      }).status,
    }).toEqual({
      blank: { _tag: "Shown", lines: [] },
      "the answer of an older text": { _tag: "Pending" },
      "a fault that waits": { _tag: "Pending" },
      "a fault that shows": {
        _tag: "Shown",
        lines: [
          {
            kind: "fault",
            fault: { _tag: "Form", form: "word-or-condition", part: refused },
          },
        ],
      },
      "values that do not exist": {
        _tag: "Shown",
        lines: [
          { kind: "unknown", key: "author", value: "Zzzq" },
          { kind: "unknown", key: "tag", value: "metod" },
          { kind: "unknown", key: "type", value: "boo" },
          { kind: "unknown-more", count: 1 },
          { kind: "hint", hint: { kind: "operator", text: "AND" } },
        ],
      },
      "groups of alternatives": {
        _tag: "Shown",
        lines: [
          {
            kind: "reading",
            groups: [
              {
                key: "type",
                alternatives: [
                  { text: "thesis", quoted: false },
                  { text: "book", quoted: false },
                ],
              },
              {
                key: null,
                alternatives: [
                  { text: "self attention", quoted: true },
                  { text: "transformer", quoted: false },
                ],
              },
            ],
          },
        ],
      },
      "a group with an open parenthesis": {
        _tag: "Shown",
        lines: [{ kind: "syntax", hint: { form: "open-group" } }],
      },
    });
  });

  it.each<[string, Partial<QuerySearch>, SyntaxHint[]]>([
    ["memory or attention", {}, [{ form: "or-word", text: "or" }]],
    ["memory Ｏr", {}, []],
    ['"memory or attention" -or x', {}, []],
    [
      'autor:Posner -autor:x 作者:x title:"working memory"',
      {},
      [
        { form: "key", key: "autor:", near: "author" },
        { form: "key", key: "title:", near: null },
      ],
    ],
    [
      "-tag:a -color:red AI：机遇 https://zotlit.com 10:30 Memory: a study tag:",
      {},
      [],
    ],
    [
      "tag:a,b -collection:c，d",
      {
        conditions: [
          [condition("tag", "a,b", unknown)],
          [condition("collection", "c，d", { excluded: true, unknown: true })],
        ],
      },
      [
        { form: "list", key: "tag", excluded: false, values: ["a", "b"] },
        { form: "list", key: "collection", excluded: true, values: ["c", "d"] },
      ],
    ],
    ["tag:a,b", { conditions: [[condition("tag", "a,b")]] }, []],
    ['tag:"a,b"', { conditions: [[condition("tag", "a,b", unknown)]] }, []],
    ["(memory OR attention) (review", {}, []],
  ])("gives the hints of %j", (text, search, hints) => {
    const { status } = read(text, search);
    expect(
      status._tag === "Shown" &&
        status.lines.flatMap((line) =>
          line.kind === "syntax" ? [line.hint] : [],
        ),
    ).toEqual(hints);
  });

  it("names the papers of a citation by title, and says why one gives nothing", () => {
    const lines = (...conditions: QuerySearch["conditions"]) => {
      const { status } = read("cites:a", { conditions });
      return status._tag === "Shown" ? status.lines : null;
    };
    expect({
      "one paper": lines([
        condition("cites", "a", { titles: ["A"], excluded: true }),
      ]),
      "one of two, and one that does not exist": lines([
        condition("cites", "a", { titles: ["A"] }),
        condition("cites", "b", { titles: ["B"] }),
        condition("cites", "c", unknown),
      ]),
      "a paper with no title": lines([condition("citedby", "a")]),
      "a paper whose PDF has no text": lines([
        condition("citedby", "a", { titles: ["A"], unread: "no-text" }),
      ]),
    }).toEqual({
      "one paper": [
        { kind: "citations", key: "cites", excluded: true, titles: ["A"] },
      ],
      "one of two, and one that does not exist": [
        {
          kind: "citations",
          key: "cites",
          excluded: false,
          titles: ["A", "B"],
        },
      ],
      "a paper with no title": [
        { kind: "citations", key: "citedby", excluded: false, titles: ["a"] },
      ],
      "a paper whose PDF has no text": [
        { kind: "unread", reason: "no-text", title: "A" },
      ],
    });
  });
});
