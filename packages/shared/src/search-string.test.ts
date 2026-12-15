import { describe, expect, it } from "vitest";

import type { ParsedSearch, SearchTerm } from "./search-string.ts";
import { parseSearch } from "./search-string.ts";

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

function parsed(
  terms: SearchTerm[],
  tokens: Partial<Record<Name, SearchTerm[]>> = {},
): ParsedSearch<Name> {
  return { terms, tokens: { tag: [], color: [], ...tokens } };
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
    ["－tag:method", parsed([], { tag: [not(bare("method"))] })],
    ["a\u0085b\u0085", parsed([bare("a"), bare("b")])],
    ["a\u200Bb", parsed([bare("a\u200Bb")])],
    [
      "tag:method TAG:Survey",
      parsed([], { tag: [bare("method"), bare("Survey")] }),
    ],
    ['tag:"to read"', parsed([], { tag: [phrase("to read")] })],
    [
      "tag：方法 color：“深 红”",
      parsed([], { tag: [bare("方法")], color: [phrase("深 红")] }),
    ],
    [
      '-tag:method -tag:"to read"',
      parsed([], { tag: [not(bare("method")), not(phrase("to read"))] }),
    ],
    ["tag:a:b", parsed([], { tag: [bare("a:b")] })],
    ['tag:a"b c"', parsed([phrase("b c")], { tag: [bare("a")] })],
    ['"a"tag:b', parsed([phrase("a"), bare("tag:b")])],
    ["note:x -paper:y", parsed([bare("note:x"), not(bare("paper:y"))])],
    ['tag: fig tag:"" -tag: tag:', parsed([bare("fig")])],
    [
      'tag：方法 "self attention" -survey 注意力',
      parsed([phrase("self attention"), not(bare("survey")), bare("注意力")], {
        tag: [bare("方法")],
      }),
    ],
  ])("parses %j", (input, expected) => {
    expect(parseSearch(input, NAMES)).toEqual(expected);
  });

  it("matches a token name to a caller name without case", () => {
    expect(parseSearch("PAPER:x", ["Paper"])).toEqual({
      terms: [],
      tokens: { Paper: [bare("x")] },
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
      for (const term of [...terms, ...Object.values(tokens).flat()]) {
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
