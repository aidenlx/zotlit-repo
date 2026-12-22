import { describe, expect, it } from "vitest";

import type {
  ParsedSearch,
  SearchGroup,
  SearchPart,
  SearchTerm,
  SearchToken,
  UnsupportedSearchForm,
  UnsupportedSearchPart,
  YearSpan,
} from "./search-string.ts";
import { parseSearch, parseYearSpan } from "./search-string.ts";

const NAMES = ["tag", "color"] as const;
type Name = (typeof NAMES)[number];

const bare = (text: string): SearchTerm => ({
  text,
  quoted: false,
  excluded: false,
});
const phrase = (text: string): SearchTerm => ({
  text,
  quoted: true,
  excluded: false,
});
const not = (term: SearchTerm): SearchTerm => ({ ...term, excluded: true });

const tag = (term: SearchTerm) => ({ ...term, name: "tag" as const });
const color = (term: SearchTerm) => ({ ...term, name: "color" as const });

type Token = SearchToken<Name>;

const or = <Term extends SearchTerm>(...terms: [Term, Term, ...Term[]]) =>
  terms;

const groups = <Term extends SearchTerm>(
  terms: readonly (Term | SearchGroup<Term>)[],
): SearchGroup<Term>[] => terms.map((term) => ("text" in term ? [term] : term));

function parsed(
  terms: readonly (SearchTerm | SearchGroup)[],
  tokens: readonly (Token | SearchGroup<Token>)[] = [],
  loneOrs: readonly SearchPart[] = [],
): ParsedSearch<Name> {
  return {
    terms: groups(terms),
    tokens: groups(tokens),
    loneOrs,
    unsupported: [],
  };
}

const unread = (
  kind: UnsupportedSearchForm,
  text: string,
  from: number,
): UnsupportedSearchPart => ({ kind, text, from, to: from + text.length });

const at = (text: string, from: number, to: number): SearchPart => ({
  text,
  from,
  to,
});

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const GENERATED_SEED = 2026;
const GENERATED_COUNT = 2000;
const PIECES = [
  "tag",
  "TAG",
  "Color",
  "note",
  "x",
  "y1",
  "注意力",
  "C++",
  "10.1000/",
  ":",
  "：",
  "-",
  '"',
  "“",
  "”",
  "＂",
  " ",
  "\u3000",
  "\t",
  "－",
  "\u0085",
  "\u200B",
] as const;
const MARKS = new Set(
  Array.from(`"“”＂-－:：${NAMES.join("")}${NAMES.join("").toUpperCase()}`),
);

const visible = (text: string) =>
  Array.from(text).filter((char) => char.trim() !== "" && char !== "\u0085");

describe("parseSearch", () => {
  it.each<[string, ParsedSearch<Name>]>([
    [
      "Attention  model\u3000注意力",
      parsed([bare("Attention"), bare("model"), bare("注意力")]),
    ],
    ['"self attention”', parsed([phrase("self attention")])],
    [
      'model "self attention ',
      parsed([bare("model"), phrase("self attention ")]),
    ],
    ['"" "  " x', parsed([bare("x")])],
    ['a"b c"d', parsed([bare("a"), phrase("b c"), bare("d")])],
    ["10.1000/x:y Re:", parsed([bare("10.1000/x:y"), bare("Re:")])],
    ["-survey", parsed([not(bare("survey"))])],
    ['a - b - "c d"', parsed([bare("a"), bare("b"), phrase("c d")])],
    ["pre-commit", parsed([bare("pre-commit")])],
    ['"a"-"b"', parsed([phrase("a"), not(phrase("b"))])],
    ['－"a b"', parsed([not(phrase("a b"))])],
    [
      "tag：方法 color：“深 红” TAG:x",
      parsed([], [tag(bare("方法")), color(phrase("深 红")), tag(bare("x"))]),
    ],
    [
      '-tag:method -tag:"to read"',
      parsed([], [tag(not(bare("method"))), tag(not(phrase("to read")))]),
    ],
    ["tag:a:b", parsed([], [tag(bare("a:b"))])],
    ["note:x -paper:y", parsed([bare("note:x"), not(bare("paper:y"))])],
    [
      'tag: fig tag:"" -tag: tag:"  "',
      parsed([
        bare("tag:"),
        bare("fig"),
        bare("tag:"),
        not(bare("tag:")),
        bare("tag:"),
      ]),
    ],
  ])("parses %j", (input, expected) => {
    expect(parseSearch(input, NAMES)).toEqual(expected);
  });

  it.each<[string, ParsedSearch<Name>]>([
    ["-tag:theory))", parsed([bare("))")], [tag(not(bare("theory")))])],
    ["tag:f(x)", parsed([], [tag(bare("f(x)"))])],
    [
      "（figure tag:talk）",
      parsed([bare("（figure"), bare("）")], [tag(bare("talk"))]),
    ],
  ])(
    "keeps a closing parenthesis out of a value with no opening one: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it.each<[string, ParsedSearch<Name>]>([
    [
      "color:, -tag:. tag:))",
      parsed([bare("color:,"), not(bare("tag:.")), bare("tag:))")]),
    ],
    ["tag:⭐ tag:+", parsed([], [tag(bare("⭐")), tag(bare("+"))])],
  ])(
    "reads a key with an unquoted value made only of punctuation as text: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it.each<[string, ParsedSearch<Name>]>([
    ["(tag:x", parsed([bare("(")], [tag(bare("x"))])],
    ["(tag:x)", parsed([bare("(tag:x)")])],
  ])(
    "keeps an opening parenthesis with no pair out of the key after it: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it("gives a value for each input and keeps each character but the quotes, the token prefixes and the dashes", () => {
    const next = random(GENERATED_SEED);
    for (let index = 0; index < GENERATED_COUNT; index++) {
      const input = Array.from(
        { length: Math.floor(next() * 12) },
        () => PIECES[Math.floor(next() * PIECES.length)],
      ).join("");
      const { terms, tokens } = parseSearch(input, NAMES);
      const left = visible(input);
      for (const term of [...terms.flat(), ...tokens.flat()]) {
        const where = `${JSON.stringify(input)} gives ${JSON.stringify(term)}`;
        expect(input, where).toContain(term.text);
        expect(visible(term.text), where).not.toEqual([]);
        for (const char of visible(term.text)) {
          const at = left.indexOf(char);
          expect(at, where).toBeGreaterThanOrEqual(0);
          left.splice(at, 1);
        }
      }
      expect(
        left.filter((char) => !MARKS.has(char)),
        JSON.stringify(input),
      ).toEqual([]);
    }
  });
});

describe("OR and parentheses", () => {
  it.each<[string, ParsedSearch<Name>]>([
    ["a OR b OR c", parsed([or(bare("a"), bare("b"), bare("c"))])],
    ["(a) OR (b)", parsed([or(bare("a"), bare("b"))])],
    ["（a OR b）", parsed([or(bare("a"), bare("b"))])],
    [
      "(a OR b) (c OR d) e",
      parsed([or(bare("a"), bare("b")), or(bare("c"), bare("d")), bare("e")]),
    ],
    ["(tag:a OR TAG:b)", parsed([], [or(tag(bare("a")), tag(bare("b")))])],
    ["or a Or b", parsed([bare("or"), bare("a"), bare("Or"), bare("b")])],
    ['"OR" a', parsed([phrase("OR"), bare("a")])],
    [
      "a AND b NOT c | d",
      parsed(["a", "AND", "b", "NOT", "c", "|", "d"].map(bare)),
    ],
    ["OR a", parsed([bare("a")], [], [at("OR", 0, 2)])],
    [
      "a OR OR b",
      parsed([bare("a"), bare("b")], [], [at("OR", 2, 4), at("OR", 5, 7)]),
    ],
    ["(attention OR vig", parsed([or(bare("(attention"), bare("vig"))])],
    ["(a OR b))", parsed([or(bare("a"), bare("b")), bare(")")])],
    ["a OR - b", parsed([or(bare("a"), bare("b"))])],
    ["(f(x) OR g)", parsed([or(bare("f(x)"), bare("g"))])],
    [
      "(tag:to-read OR tag:theory",
      parsed([bare("(")], [or(tag(bare("to-read")), tag(bare("theory")))]),
    ],
  ])("reads %j", (input, expected) => {
    expect(parseSearch(input, NAMES)).toEqual(expected);
  });

  it.each<[string, ParsedSearch<Name>]>([
    [
      "Deep learning (LeCun et al., 2015)",
      parsed(["Deep", "learning", "(LeCun", "et", "al.,", "2015)"].map(bare)),
    ],
    [
      "10.1016/S0140-6736(20)30183-5",
      parsed([bare("10.1016/S0140-6736(20)30183-5")]),
    ],
    ["1) memory", parsed([bare("1)"), bare("memory")])],
  ])(
    "reads a parenthesis with no OR inside or beside it as text: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it.each<[string, UnsupportedSearchPart]>([
    ["memory OR tag:x", unread("word-or-condition", "memory OR tag:x", 0)],
    ["tag:x OR color:red", unread("two-keys", "tag:x OR color:red", 0)],
    ["a OR -b", unread("excluded-in-or", "a OR -b", 0)],
    ["(a OR b c)", unread("more-in-parentheses", "(a OR b c)", 0)],
    ["x (a b) OR c", unread("more-in-parentheses", "(a b)", 2)],
    ["((a OR b))", unread("nested-parentheses", "((a OR b))", 0)],
    ["-(a OR b)", unread("excluded-parentheses", "-(a OR b)", 0)],
    ["注意力 tag:x OR 方法", unread("word-or-condition", "tag:x OR 方法", 4)],
  ])("does not read %j", (input, part) => {
    expect(parseSearch(input, NAMES).unsupported[0]).toEqual(part);
  });

  it("gives a form the same kind and the same part, in parentheses and without them", () => {
    const parts = (input: string) => parseSearch(input, NAMES).unsupported;
    const part = parts("tag:a OR color:red")[0]!;
    const moved = (by: number) => ({
      ...part,
      from: part.from + by,
      to: part.to + by,
    });
    expect(part.kind).toBe("two-keys");
    expect({
      enclosed: parts("(tag:a OR color:red)"),
      beside: parts("x (tag:a OR color:red) y"),
      joined: parts("(tag:a OR color:red) OR z"),
    }).toEqual({
      enclosed: [moved(1)],
      beside: [moved(3)],
      joined: [moved(1)],
    });
  });

  it.each<[string, readonly string[]]>([
    [
      "(tag:a OR tag:b) memory",
      ["(tag:a OR t", "(tag:a OR ta", "(tag:a OR tag", "(tag:a OR tag:"],
    ],
    [
      'tag:a OR tag:"b c"',
      [
        "tag:a OR t",
        "tag:a OR ta",
        "tag:a OR tag",
        "tag:a OR tag:",
        'tag:a OR tag:"',
      ],
    ],
  ])(
    "gives a part only for a key that a person still types after an OR, and that part ends at the end of the text, for each start of %j",
    (text, typing) => {
      const starts = Array.from({ length: text.length + 1 }, (_, length) =>
        text.slice(0, length),
      );
      expect(
        starts.flatMap((start) => {
          const { unsupported } = parseSearch(start, NAMES);
          return unsupported.length === 0
            ? []
            : [
                {
                  start,
                  ends: unsupported.map(({ to }) => to === start.length),
                },
              ];
        }),
      ).toEqual(typing.map((start) => ({ start, ends: [true] })));
    },
  );

  it("ends the part before a space that a person types after it", () => {
    expect(parseSearch("tag:theory OR ta ", NAMES).unsupported).toEqual([
      unread("word-or-condition", "tag:theory OR ta", 0),
    ]);
  });

  it("lists each part that it does not read, in the order of the text, gives one part for a chain of OR, and joins each other OR", () => {
    const { terms, tokens, unsupported } = parseSearch(
      "a OR tag:x OR tag:y -(b) c OR d",
      NAMES,
    );
    expect({ terms, tokens, unsupported }).toEqual({
      terms: [[bare("a")], [not(bare("(b)"))], or(bare("c"), bare("d"))],
      tokens: [[tag(bare("x"))], [tag(bare("y"))]],
      unsupported: [
        { kind: "word-or-condition", text: "a OR tag:x", from: 0, to: 10 },
        { kind: "excluded-parentheses", text: "-(b)", from: 20, to: 24 },
      ],
    });
  });

  it("joins no excluded term, joins tokens of one name only, and gives parts that are the text at their offsets, for 5,000 random texts with OR", () => {
    const next = random(GENERATED_SEED + 2);
    const pieces = [
      "OR",
      "OR",
      "a",
      "b",
      '"c d"',
      "-e",
      "tag:x",
      "-tag:y",
      "color:red",
      "(",
      ")",
      "(f",
      "g)",
      "-(",
      "（",
      "）",
      "注意力",
      "😀",
    ];
    for (let index = 0; index < 5000; index++) {
      const input = Array.from(
        { length: 1 + Math.floor(next() * 9) },
        () => pieces[Math.floor(next() * pieces.length)],
      ).join(next() < 0.8 ? " " : "");
      const read = parseSearch(input, NAMES);
      const where = JSON.stringify(input);
      for (const group of [...read.terms, ...read.tokens].filter(
        (joined) => joined.length > 1,
      ))
        expect(
          group.some((term) => term.excluded),
          where,
        ).toBe(false);
      for (const group of read.tokens)
        expect(new Set(group.map(({ name }) => name)).size, where).toBe(1);
      for (const part of [...read.loneOrs, ...read.unsupported])
        expect(input.slice(part.from, part.to), where).toBe(part.text);
      for (const part of read.loneOrs) expect(part.text, where).toBe("OR");
    }
  });
});

describe("parseYearSpan", () => {
  it.each<[string, YearSpan | null]>([
    ["2019", { from: 2019, to: 2019 }],
    ["2015..2019", { from: 2015, to: 2019 }],
    ["2019..2015", { from: 2015, to: 2019 }],
    ["2015..", { from: 2015, to: null }],
    ["..1990", { from: null, to: 1990 }],
    ["..", null],
    ["2015-2019", null],
    ["20192020", null],
  ])("reads %j", (text, span) => {
    expect(parseYearSpan(text)).toEqual(span);
  });
});
