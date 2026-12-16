import { describe, expect, it } from "vitest";

import { parseSearch as parseSearchBeforeOr } from "./__fixtures__/search-string-before-or.ts";
import type {
  ParsedSearch,
  SearchGroup,
  SearchMark,
  SearchMarkKind,
  SearchPart,
  SearchTerm,
  SearchToken,
  UnsupportedSearchForm,
  UnsupportedSearchPart,
  YearSpan,
} from "./search-string.ts";
import {
  parseSearch,
  parseYearSpan,
  searchMarks,
  searchOrGroups,
} from "./search-string.ts";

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
    ["", parsed([])],
    [" \t\u3000\n ", parsed([])],
    [
      "Attention  model\u3000注意力",
      parsed([bare("Attention"), bare("model"), bare("注意力")]),
    ],
    [
      '"self attention" model',
      parsed([phrase("self attention"), bare("model")]),
    ],
    ["“self attention”", parsed([phrase("self attention")])],
    ["＂self attention＂", parsed([phrase("self attention")])],
    ['"self attention”', parsed([phrase("self attention")])],
    [
      'model "self attention ',
      parsed([bare("model"), phrase("self attention ")]),
    ],
    ['"" "  " x', parsed([bare("x")])],
    ['a"b c"d', parsed([bare("a"), phrase("b c"), bare("d")])],
    ["“Attention”-based", parsed([phrase("Attention"), bare("-based")])],
    ["C++", parsed([bare("C++")])],
    ["10.1000/x:y Re:", parsed([bare("10.1000/x:y"), bare("Re:")])],
    ["tags color", parsed([bare("tags"), bare("color")])],
    ["-survey", parsed([not(bare("survey"))])],
    ['-"a b"', parsed([not(phrase("a b"))])],
    ['a - b - "c d"', parsed([bare("a"), bare("b"), phrase("c d")])],
    ["pre-commit", parsed([bare("pre-commit")])],
    ["--x", parsed([not(bare("-x"))])],
    ['"a"-"b"', parsed([phrase("a"), not(phrase("b"))])],
    ['"a"－"b"', parsed([phrase("a"), not(phrase("b"))])],
    ['"a"- b', parsed([phrase("a"), bare("b")])],
    ["－survey", parsed([not(bare("survey"))])],
    ['－"a b"', parsed([not(phrase("a b"))])],
    ["－tag:method", parsed([], [tag(not(bare("method")))])],
    ["a\u0085b\u0085", parsed([bare("a"), bare("b")])],
    ["a\u200Bb", parsed([bare("a\u200Bb")])],
    [
      "tag:method TAG:Survey",
      parsed([], [tag(bare("method")), tag(bare("Survey"))]),
    ],
    ['tag:"to read"', parsed([], [tag(phrase("to read"))])],
    [
      "tag：方法 color：“深 红” TAG:x",
      parsed([], [tag(bare("方法")), color(phrase("深 红")), tag(bare("x"))]),
    ],
    [
      '-tag:method -tag:"to read"',
      parsed([], [tag(not(bare("method"))), tag(not(phrase("to read")))]),
    ],
    ["tag:a:b", parsed([], [tag(bare("a:b"))])],
    ['tag:a"b c"', parsed([phrase("b c")], [tag(bare("a"))])],
    ['"a"tag:b', parsed([phrase("a"), bare("tag:b")])],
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
    [
      'tag：方法 "self attention" -survey 注意力',
      parsed(
        [phrase("self attention"), not(bare("survey")), bare("注意力")],
        [tag(bare("方法"))],
      ),
    ],
  ])("parses %j", (input, expected) => {
    expect(parseSearch(input, NAMES)).toEqual(expected);
  });

  it.each<[string, ParsedSearch<Name>]>([
    ["-tag:theory))", parsed([bare("))")], [tag(not(bare("theory")))])],
    ['tag:"a)"', parsed([], [tag(phrase("a)"))])],
    ["tag:f(x)", parsed([], [tag(bare("f(x)"))])],
    ["tag:(x)", parsed([], [tag(bare("(x)"))])],
    ["tag:a)b)", parsed([bare(")")], [tag(bare("a)b"))])],
    ["tag:)", parsed([bare("tag:)")])],
    ["memory)", parsed([bare("memory)")])],
    [
      "figure tag:talk）",
      parsed([bare("figure"), bare("）")], [tag(bare("talk"))]),
    ],
    [
      "（figure tag:talk）",
      parsed([bare("（figure"), bare("）")], [tag(bare("talk"))]),
    ],
    ["tag:f（x）", parsed([], [tag(bare("f（x）"))])],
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
    ["TAG：-", parsed([bare("TAG：-")])],
    ["tag:⭐ tag:+", parsed([], [tag(bare("⭐")), tag(bare("+"))])],
    ['tag:")" color:","', parsed([], [tag(phrase(")")), color(phrase(","))])],
    ["tag:a, color:red,", parsed([], [tag(bare("a,")), color(bare("red,"))])],
  ])(
    "reads a key with an unquoted value made only of punctuation as text: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it.each<[string, ParsedSearch<Name>]>([
    ["(tag:x", parsed([bare("(")], [tag(bare("x"))])],
    ["（-tag:x", parsed([bare("（")], [tag(not(bare("x")))])],
    ["((tag:x", parsed([bare("((")], [tag(bare("x"))])],
    ['(tag:"to read"', parsed([bare("(")], [tag(phrase("to read"))])],
    ["(attention", parsed([bare("(attention")])],
    ["(tag:", parsed([bare("(tag:")])],
    ["(tag:x)", parsed([bare("(tag:x)")])],
    ["((tag:x)", parsed([bare("((tag:x)")])],
    ["-(tag:x", parsed([not(bare("(tag:x"))])],
  ])(
    "keeps an opening parenthesis with no pair out of the key after it: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it("matches a token name to a caller name without case", () => {
    expect(parseSearch("PAPER:x", ["Paper"])).toEqual({
      terms: [],
      tokens: [[{ ...bare("x"), name: "Paper" }]],
      loneOrs: [],
      unsupported: [],
    });
  });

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

const TITLES = [
  "Attention (a review of methods)",
  "Deep learning (LeCun et al., 2015)",
  "10.1016/S0140-6736(20)30183-5",
  "f(x) models",
  "1) memory",
  "(tag:x)",
  "Memory（短期）",
] as const;

describe("OR and parentheses", () => {
  it.each<[string, ParsedSearch<Name>]>([
    ["a OR b OR c", parsed([or(bare("a"), bare("b"), bare("c"))])],
    [
      '"river towns" OR estuary',
      parsed([or(phrase("river towns"), bare("estuary"))]),
    ],
    ["(a OR b)", parsed([or(bare("a"), bare("b"))])],
    ["(a) OR b", parsed([or(bare("a"), bare("b"))])],
    ["a OR (b)", parsed([or(bare("a"), bare("b"))])],
    ["(a OR b) OR c", parsed([or(bare("a"), bare("b"), bare("c"))])],
    ["(a) OR (b)", parsed([or(bare("a"), bare("b"))])],
    ["（a OR b）", parsed([or(bare("a"), bare("b"))])],
    [
      "(a OR b) (c OR d) e",
      parsed([or(bare("a"), bare("b")), or(bare("c"), bare("d")), bare("e")]),
    ],
    [
      "tag:x (attention OR vigilance)",
      parsed([or(bare("attention"), bare("vigilance"))], [tag(bare("x"))]),
    ],
    [
      '("river towns" OR -) x',
      parsed([phrase("river towns"), bare("x")], [], [at("OR", 15, 17)]),
    ],
    ['a OR "b c"', parsed([or(bare("a"), phrase("b c"))])],
    ["tag:a OR tag:b", parsed([], [or(tag(bare("a")), tag(bare("b")))])],
    ["(tag:a OR TAG:b)", parsed([], [or(tag(bare("a")), tag(bare("b")))])],
    [
      'color:red OR color:"深 红"',
      parsed([], [or(color(bare("red")), color(phrase("深 红")))]),
    ],
    ["or a Or b", parsed([bare("or"), bare("a"), bare("Or"), bare("b")])],
    ['"OR" a', parsed([phrase("OR"), bare("a")])],
    ['a OR"b"', parsed([bare("a"), bare("OR"), phrase("b")])],
    ["aOR b ORb", parsed([bare("aOR"), bare("b"), bare("ORb")])],
    [
      "a AND b NOT c | d",
      parsed(["a", "AND", "b", "NOT", "c", "|", "d"].map(bare)),
    ],
    ["OR a", parsed([bare("a")], [], [at("OR", 0, 2)])],
    ["a OR", parsed([bare("a")], [], [at("OR", 2, 4)])],
    [
      "a OR OR b",
      parsed([bare("a"), bare("b")], [], [at("OR", 2, 4), at("OR", 5, 7)]),
    ],
    ["(a) OR", parsed([bare("a")], [], [at("OR", 4, 6)])],
    ["( OR a)", parsed([bare("a")], [], [at("OR", 2, 4)])],
    ["(attention OR vig", parsed([or(bare("(attention"), bare("vig"))])],
    ["a OR b)", parsed([or(bare("a"), bare("b)"))])],
    ["(a OR b))", parsed([or(bare("a"), bare("b")), bare(")")])],
    ["((a OR b)", parsed([bare("("), or(bare("a"), bare("b"))])],
    [")(a OR b)", parsed([or(bare(")(a"), bare("b)"))])],
    ["a OR - b", parsed([or(bare("a"), bare("b"))])],
    ["a - OR b", parsed([or(bare("a"), bare("b"))])],
    ["(f(x) OR g)", parsed([or(bare("f(x)"), bare("g"))])],
    ["(a OR f(x))", parsed([or(bare("a"), bare("f(x)"))])],
    [
      "(tag:to-read OR tag:theory",
      parsed([bare("(")], [or(tag(bare("to-read")), tag(bare("theory")))]),
    ],
    [
      "（tag:a OR tag:b",
      parsed([bare("（")], [or(tag(bare("a")), tag(bare("b")))]),
    ],
    ["-tag:x OR", parsed([], [tag(not(bare("x")))], [at("OR", 7, 9)])],
    ["f(x) OR g(y)", parsed([or(bare("f(x)"), bare("g(y)"))])],
    [
      "(a b) c OR d",
      parsed([bare("(a"), bare("b)"), or(bare("c"), bare("d"))]),
    ],
  ])("reads %j", (input, expected) => {
    expect(parseSearch(input, NAMES)).toEqual(expected);
  });

  it.each<[string, ParsedSearch<Name>]>([
    [
      "Attention (a review of methods)",
      parsed(["Attention", "(a", "review", "of", "methods)"].map(bare)),
    ],
    [
      "Deep learning (LeCun et al., 2015)",
      parsed(["Deep", "learning", "(LeCun", "et", "al.,", "2015)"].map(bare)),
    ],
    [
      "10.1016/S0140-6736(20)30183-5",
      parsed([bare("10.1016/S0140-6736(20)30183-5")]),
    ],
    ["f(x) models", parsed([bare("f(x)"), bare("models")])],
    ["1) memory", parsed([bare("1)"), bare("memory")])],
    ["(tag:x)", parsed([bare("(tag:x)")])],
    ["tag:x)", parsed([bare(")")], [tag(bare("x"))])],
    ["S0140-6736 a-b", parsed([bare("S0140-6736"), bare("a-b")])],
    ["((a b)) (c", parsed([bare("((a"), bare("b))"), bare("(c")])],
  ])(
    "reads a parenthesis with no OR inside or beside it as text: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it.each<[string, UnsupportedSearchPart]>([
    ["memory OR tag:x", unread("word-or-condition", "memory OR tag:x", 0)],
    ["a OR b OR tag:x c", unread("word-or-condition", "a OR b OR tag:x", 0)],
    ["tag:x OR color:red", unread("two-keys", "tag:x OR color:red", 0)],
    ["a OR -b", unread("excluded-in-or", "a OR -b", 0)],
    ["-tag:a OR tag:b", unread("excluded-in-or", "-tag:a OR tag:b", 0)],
    ['x -"a b" OR c', unread("excluded-in-or", '-"a b" OR c', 2)],
    ["(a OR b c)", unread("more-in-parentheses", "(a OR b c)", 0)],
    ["x (a b) OR c", unread("more-in-parentheses", "(a b)", 2)],
    [
      "Attention (a review of methods) OR memory",
      unread("more-in-parentheses", "(a review of methods)", 10),
    ],
    ["((a OR b))", unread("nested-parentheses", "((a OR b))", 0)],
    ["(a OR (b OR c))", unread("nested-parentheses", "(a OR (b OR c))", 0)],
    ["x -(a b)", unread("excluded-parentheses", "-(a b)", 2)],
    ["-(a)", unread("excluded-parentheses", "-(a)", 0)],
    ["-(a OR b)", unread("excluded-parentheses", "-(a OR b)", 0)],
    ["－（a）", unread("excluded-parentheses", "－（a）", 0)],
    [
      "(myopathy chinese OR f(x))",
      unread("more-in-parentheses", "(myopathy chinese OR f(x))", 0),
    ],
    [
      "(myopathy chinese OR fx)",
      unread("more-in-parentheses", "(myopathy chinese OR fx)", 0),
    ],
    ["😀 OR tag:x", unread("word-or-condition", "😀 OR tag:x", 0)],
    ["注意力 tag:x OR 方法", unread("word-or-condition", "tag:x OR 方法", 4)],
  ])("does not read %j", (input, part) => {
    expect(parseSearch(input, NAMES).unsupported[0]).toEqual(part);
  });

  it.each<[string, UnsupportedSearchForm]>([
    ["memory OR -attention", "excluded-in-or"],
    ["-tag:a OR tag:b", "excluded-in-or"],
    ["color:red OR memory", "word-or-condition"],
    ["a OR b OR tag:x", "word-or-condition"],
    ["tag:a OR color:red", "two-keys"],
    ["tag:a OR tag:b OR color:red", "two-keys"],
  ])(
    "gives %j the same form, and the same part, in parentheses and without them",
    (text, form) => {
      const parts = (input: string) => parseSearch(input, NAMES).unsupported;
      const part = parts(text)[0]!;
      const moved = (by: number) => ({
        ...part,
        from: part.from + by,
        to: part.to + by,
      });
      expect(part.kind).toBe(form);
      expect({
        enclosed: parts(`(${text})`),
        beside: parts(`x (${text}) y`),
        joined: parts(`(${text}) OR z`),
      }).toEqual({
        enclosed: [moved(1)],
        beside: [moved(3)],
        joined: [moved(1)],
      });
    },
  );

  it.each<[string, readonly string[]]>([
    [
      "(tag:a OR tag:b) memory",
      ["(tag:a OR t", "(tag:a OR ta", "(tag:a OR tag", "(tag:a OR tag:"],
    ],
    [
      "（tag:a OR tag:b） memory",
      ["（tag:a OR t", "（tag:a OR ta", "（tag:a OR tag", "（tag:a OR tag:"],
    ],
    [
      "(color:red OR color:green)",
      [
        "(color:red OR c",
        "(color:red OR co",
        "(color:red OR col",
        "(color:red OR colo",
        "(color:red OR color",
        "(color:red OR color:",
      ],
    ],
    [
      "tag:theory OR tag:x",
      [
        "tag:theory OR t",
        "tag:theory OR ta",
        "tag:theory OR tag",
        "tag:theory OR tag:",
      ],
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

  it("gives the terms and tokens of the parser of next for 5,000 random texts with no OR, no - before a pair of parentheses, no key with a value made only of punctuation, no opening parenthesis before a key and no full-width parenthesis in a value", () => {
    const next = random(GENERATED_SEED + 1);
    const pieces = [
      ...PIECES,
      ...TITLES,
      "(",
      ")",
      "（",
      "）",
      "((",
      "))",
      ")(",
      "or",
      "Or",
      "xOR",
      '"OR"',
      "tag:",
      "color:",
      "red",
      "a",
      "b",
      ",",
    ];
    const HAS_OR = /(?:^|[\s\x85])OR(?=[\s\x85]|$)/u;
    const MINUS_PAIR = /(?:^|[\s\x85])[-－][(（]/u;
    const PUNCTUATION_VALUE =
      /(?:^|[\s\x85])[-－]?(?:tag|color)[:：]\p{P}+(?=[\s\x85"“”＂]|$)/iu;
    const OPEN_BEFORE_KEY = /(?:^|[\s\x85])[(（]+[-－]?(?:tag|color)[:：]/iu;
    const FULL_WIDTH_IN_VALUE =
      /(?:^|[\s\x85])[-－]?(?:tag|color)[:：][^\s\x85"“”＂]*[（）]/iu;
    let compared = 0;
    let paired = 0;
    while (compared < 5000) {
      const input = Array.from(
        { length: 1 + Math.floor(next() * 10) },
        () => pieces[Math.floor(next() * pieces.length)],
      ).join(next() < 0.7 ? " " : "");
      if (
        HAS_OR.test(input) ||
        MINUS_PAIR.test(input) ||
        PUNCTUATION_VALUE.test(input) ||
        OPEN_BEFORE_KEY.test(input) ||
        FULL_WIDTH_IN_VALUE.test(input)
      )
        continue;
      compared++;
      if (/[(（].*[)）]/u.test(input)) paired++;
      const oracle = parseSearchBeforeOr(input, NAMES);
      expect(parseSearch(input, NAMES), JSON.stringify(input)).toEqual({
        terms: oracle.terms.map((term) => [term]),
        tokens: oracle.tokens.map((token) => [token]),
        loneOrs: [],
        unsupported: [],
      });
    }
    expect(paired).toBeGreaterThan(1000);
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

const mark = (kind: SearchMarkKind, from: number, to: number): SearchMark => ({
  from,
  to,
  kind,
});

const QUOTES = /["“”＂]/u;
const MINUSES = /^[-－]/u;

function written(slice: string, excluded: boolean) {
  const body = excluded ? slice.slice(1) : slice;
  if (!QUOTES.test(body.charAt(0)))
    return { text: body.split(QUOTES)[0], quoted: false };
  const inner = body.slice(1);
  return {
    text: QUOTES.test(inner.at(-1) ?? "") ? inner.slice(0, -1) : inner,
    quoted: true,
  };
}

const holds = (outer: SearchMark, inner: SearchMark) =>
  outer !== inner && outer.from <= inner.from && inner.to <= outer.to;

const overlaps = (a: SearchMark, b: SearchMark) =>
  a !== b && a.from < b.to && b.from < a.to;

const mayOverlap = (a: SearchMark, b: SearchMark) =>
  a.kind === "unsupported" ||
  b.kind === "unsupported" ||
  [
    [a, b],
    [b, a],
  ].some(
    ([wide, narrow]) =>
      holds(wide!, narrow!) &&
      wide!.kind === "excluded" &&
      (narrow!.kind === "key" || narrow!.kind === "value"),
  );

function expectMarksReadAsParsed(input: string) {
  const marks = searchMarks(input, NAMES);
  const read = parseSearch(input, NAMES);
  const where = JSON.stringify(input);
  const slice = ({ from, to }: SearchMark) => input.slice(from, to);
  expect(
    marks.every(({ from, to }) => 0 <= from && from < to && to <= input.length),
    where,
  ).toBe(true);
  expect(marks, where).toEqual(
    marks.toSorted((a, b) =>
      a.from === b.from ? b.to - a.to : a.from - b.from,
    ),
  );
  expect(
    marks.flatMap((a) =>
      marks
        .filter((b) => overlaps(a, b) && !mayOverlap(a, b))
        .map((b) => [a.kind, b.kind]),
    ),
    where,
  ).toEqual([]);
  const inExcluded = (inner: SearchMark) =>
    marks.some((outer) => outer.kind === "excluded" && holds(outer, inner));
  const keys = marks.filter(({ kind }) => kind === "key");
  const words = marks.filter(
    (word) =>
      ["word", "phrase", "excluded"].includes(word.kind) &&
      !keys.some((key) => holds(word, key)),
  );
  expect(
    words.map((word) => {
      const excluded = word.kind === "excluded";
      return {
        kind: word.kind,
        minus: !excluded || MINUSES.test(slice(word)),
        ...written(slice(word), excluded),
      };
    }),
    where,
  ).toEqual(
    read.terms.flat().map(({ text, quoted, excluded }) => ({
      kind: excluded ? "excluded" : quoted ? "phrase" : "word",
      minus: true,
      text,
      quoted,
    })),
  );
  const values = marks.filter(({ kind }) => kind === "value");
  expect(
    keys.map((key, index) => {
      const value = values[index]!;
      return {
        name: slice(key).slice(0, -1).toLowerCase(),
        colon: /[:：]$/u.test(slice(key)),
        adjacent: value.from === key.to,
        excluded: inExcluded(key) && inExcluded(value),
        ...written(slice(value), false),
      };
    }),
    where,
  ).toEqual(
    read.tokens.flat().map(({ name, text, quoted, excluded }) => ({
      name,
      colon: true,
      adjacent: true,
      excluded,
      text,
      quoted,
    })),
  );
  expect(values.length, where).toBe(keys.length);
  const partsOf = (kind: SearchMarkKind) =>
    marks
      .filter((one) => one.kind === kind)
      .map((one) => ({ text: slice(one), from: one.from, to: one.to }));
  expect(partsOf("skipped-or"), where).toEqual(
    read.loneOrs.toSorted((a, b) => a.from - b.from),
  );
  expect(partsOf("unsupported"), where).toEqual(
    read.unsupported.map(({ text, from, to }) => ({ text, from, to })),
  );
  expect(
    [...partsOf("or"), ...partsOf("parenthesis")].filter(
      ({ text }) => !/^(?:OR|[()（）])$/u.test(text),
    ),
    where,
  ).toEqual([]);
}

describe("searchMarks", () => {
  it.each<[string, SearchMark[]]>([
    ["", []],
    [
      "tag:x memory OR attention",
      [
        mark("key", 0, 4),
        mark("value", 4, 5),
        mark("word", 6, 12),
        mark("or", 13, 15),
        mark("word", 16, 25),
      ],
    ],
    [
      '-tag:"a b" -survey "deep learning" -"x y"',
      [
        mark("excluded", 0, 10),
        mark("key", 1, 5),
        mark("value", 5, 10),
        mark("excluded", 11, 18),
        mark("phrase", 19, 34),
        mark("excluded", 35, 41),
      ],
    ],
    ["memory OR", [mark("word", 0, 6), mark("skipped-or", 7, 9)]],
    [
      "(a OR b) c",
      [
        mark("parenthesis", 0, 1),
        mark("word", 1, 2),
        mark("or", 3, 5),
        mark("word", 6, 7),
        mark("parenthesis", 7, 8),
        mark("word", 9, 10),
      ],
    ],
    [
      "tag：a （b OR c）",
      [
        mark("key", 0, 4),
        mark("value", 4, 5),
        mark("parenthesis", 6, 7),
        mark("word", 7, 8),
        mark("or", 9, 11),
        mark("word", 12, 13),
        mark("parenthesis", 13, 14),
      ],
    ],
    [
      "memory OR tag:x",
      [
        mark("unsupported", 0, 15),
        mark("word", 0, 6),
        mark("or", 7, 9),
        mark("key", 10, 14),
        mark("value", 14, 15),
      ],
    ],
    [
      "f(x) (LeCun 2015)",
      [mark("word", 0, 4), mark("word", 5, 11), mark("word", 12, 17)],
    ],
    [
      "(tag:a OR tag:b",
      [
        mark("word", 0, 1),
        mark("key", 1, 5),
        mark("value", 5, 6),
        mark("or", 7, 9),
        mark("key", 10, 14),
        mark("value", 14, 15),
      ],
    ],
    [
      "figure tag:talk）",
      [
        mark("word", 0, 6),
        mark("key", 7, 11),
        mark("value", 11, 15),
        mark("word", 15, 16),
      ],
    ],
    [
      "x -(a b)",
      [
        mark("word", 0, 1),
        mark("unsupported", 2, 8),
        mark("excluded", 2, 5),
        mark("word", 6, 8),
      ],
    ],
  ])("marks %j", (input, marks) => {
    expect(searchMarks(input, NAMES)).toEqual(marks);
  });

  it("gives marks that agree with what parseSearch reads, for 5,000 random texts", () => {
    const next = random(GENERATED_SEED + 3);
    const pieces = [
      ...PIECES,
      "OR",
      "OR",
      "a",
      '"c d"',
      "-e",
      "tag:x",
      "-tag:y",
      'tag:"z w"',
      "color:red",
      "tag:)",
      "(",
      ")",
      "(f",
      "g)",
      "-(",
      "（",
      "）",
      "😀",
    ];
    for (let index = 0; index < 5000; index++)
      expectMarksReadAsParsed(
        Array.from(
          { length: 1 + Math.floor(next() * 10) },
          () => pieces[Math.floor(next() * pieces.length)],
        ).join(next() < 0.7 ? " " : ""),
      );
  });
});

describe("searchOrGroups", () => {
  it("gives the groups of two or more words or conditions in the order of the text", () => {
    expect(
      searchOrGroups(
        'deep tag:a OR tag:b -survey memory OR "x y" (c OR d) color:red',
        NAMES,
      ),
    ).toEqual([
      { tokens: [tag(bare("a")), tag(bare("b"))] },
      { words: [bare("memory"), phrase("x y")] },
      { words: [bare("c"), bare("d")] },
    ]);
    expect(searchOrGroups("(memory OR ) attention", NAMES)).toEqual([]);
  });
});

describe("parseYearSpan", () => {
  it.each<[string, YearSpan | null]>([
    ["2019", { from: 2019, to: 2019 }],
    ["2015..2019", { from: 2015, to: 2019 }],
    ["2019..2015", { from: 2015, to: 2019 }],
    ["2015..", { from: 2015, to: null }],
    ["..1990", { from: null, to: 1990 }],
    ["800", { from: 800, to: 800 }],
    ["..", null],
    ["", null],
    ["2015-2019", null],
    ["2015...2019", null],
    ["20192020", null],
    ["12345", null],
    ["MMXIX", null],
  ])("reads %j", (text, span) => {
    expect(parseYearSpan(text)).toEqual(span);
  });
});
