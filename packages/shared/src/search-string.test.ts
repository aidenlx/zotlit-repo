import { describe, expect, it } from "vitest";

import type { ParsedSearch, SearchTerm, YearSpan } from "./search-string.ts";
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

function parsed(
  terms: SearchTerm[],
  tokens: ParsedSearch<Name>["tokens"] = [],
): ParsedSearch<Name> {
  return { terms, tokens };
}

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
    [
      "(memory OR tag:theory)",
      parsed([bare("(memory"), bare("OR"), bare(")")], [tag(bare("theory"))]),
    ],
    ["-tag:theory))", parsed([bare("))")], [tag(not(bare("theory")))])],
    ['tag:"a)"', parsed([], [tag(phrase("a)"))])],
    ["tag:f(x)", parsed([], [tag(bare("f(x)"))])],
    ["tag:(x)", parsed([], [tag(bare("(x)"))])],
    ["tag:a)b)", parsed([bare(")")], [tag(bare("a)b"))])],
    ["tag:)", parsed([], [tag(bare(")"))])],
    ["memory)", parsed([bare("memory)")])],
  ])(
    "keeps a closing parenthesis out of a value with no opening one: %j",
    (input, expected) => {
      expect(parseSearch(input, NAMES)).toEqual(expected);
    },
  );

  it("matches a token name to a caller name without case", () => {
    expect(parseSearch("PAPER:x", ["Paper"])).toEqual({
      terms: [],
      tokens: [{ ...bare("x"), name: "Paper" }],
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
      for (const term of [...terms, ...tokens]) {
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
