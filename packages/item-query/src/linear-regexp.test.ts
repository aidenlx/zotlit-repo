import { readFileSync } from "node:fs";
import { RE2JS } from "re2js";
import { describe, expect, test } from "vitest";

import { dynamicRegExp } from "@zotlit/config/regex";

import { linearRegExp, PROGRAM_LIMIT } from "#linear-regexp.ts";
import { meteredSearches, textCompares } from "#regexp-runtime.ts";

const REASON = "a pattern of the differential test of linearRegExp";

function v8(source: string, flags: string): RegExp {
  return dynamicRegExp(REASON, source, flags);
}

function accepted(regexp: RegExp): RegExp {
  const linear = linearRegExp(regexp.source, regexp.flags);
  if (!(linear instanceof RegExp))
    throw new Error(`${String(regexp)} is unsupported: ${linear.unsupported}`);
  return linear;
}

function shape(result: RegExpExecArray | null) {
  if (result === null) return null;
  return {
    values: [...result],
    index: result.index,
    input: result.input,
    groups: result.groups === undefined ? undefined : { ...result.groups },
    nullGroups:
      result.groups === undefined ||
      Object.getPrototypeOf(result.groups) === null,
    indices:
      result.indices === undefined
        ? undefined
        : {
            pairs: [...result.indices],
            groups:
              result.indices.groups === undefined
                ? undefined
                : { ...result.indices.groups },
          },
  };
}

const TEMPLATES = [
  "$&",
  "$1",
  "$<n0>",
  "$$",
  "$`",
  "$'",
  "[x]",
  "$0",
  "$00",
  "$01",
  "$10",
  "$2$1",
  "$<",
  "$<n0",
  "$<none>",
  "$",
  "a$b",
];

function observe(regexp: RegExp, text: string): unknown[] {
  const seen: unknown[] = [];
  regexp.lastIndex = 0;
  seen.push(["test", regexp.test(text), regexp.lastIndex]);
  regexp.lastIndex = 0;
  if (regexp.global || regexp.sticky) {
    for (let step = 0; step <= text.length + 1; step++) {
      const result = regexp.exec(text);
      seen.push(["exec", shape(result), regexp.lastIndex]);
      if (result === null) break;
    }
  } else seen.push(["exec", shape(regexp.exec(text)), regexp.lastIndex]);
  for (const template of TEMPLATES) {
    regexp.lastIndex = 0;
    seen.push([
      "replace",
      template,
      text.replace(regexp, template),
      regexp.lastIndex,
    ]);
  }
  regexp.lastIndex = 0;
  seen.push([
    "replace with a function",
    text.replace(regexp, (...args: unknown[]) => JSON.stringify(args)),
    regexp.lastIndex,
  ]);
  seen.push(["split", text.split(regexp)]);
  seen.push(["split 2", text.split(regexp, 2)]);
  seen.push([
    "matchAll",
    regexp.global ? Array.from(text.matchAll(regexp), shape) : null,
  ]);
  return seen;
}

function expectSame(source: string, flags: string, texts: readonly string[]) {
  for (const variant of new Set([
    flags,
    flags.includes("g") ? flags.replace("g", "") : `${flags}g`,
  ])) {
    const original = v8(source, variant);
    const linear = accepted(original);
    expect(linear.source).toBe(original.source);
    expect(linear.flags).toBe(original.flags);
    for (const text of texts)
      expect(
        observe(linear, text),
        `/${source}/${variant} on ${JSON.stringify(text)}`,
      ).toEqual(observe(original, text));
  }
}

const TEXTS = [
  "",
  "The climate model of 1999 and the carbon cycle",
  "the Model, theory; other models",
  "Smith, John and Doe, Jane",
  "Learning: a survey — part 2: methods",
  "10.1000/ABC-123(4):5;6 and 10.12345/xyz",
  "abcdefghijklmnopqr",
  "Machine\nlearning, MACHINE LEARNING, machine-learning",
  "<b>Bold</b> and <i>it</i> with <sub>2</sub> and <SUP>3</SUP>",
  "漢字 and 中文 text, 2024 and 1850 and 2101",
  "double  spaces\t\tand\n\nlines",
  "remodel, model, (model), xmodel, _model",
  "été, Straße, ſ, K",
];

describe("ordinary patterns", () => {
  test.each([
    ["^the ", "i"],
    ["\\s+", "g"],
    ["(\\w+), (\\w+)", ""],
    ["[:—]", ""],
    ["\\d+", ""],
    ["^.{18}$", "u"],
    ["\\b(?:climate|carbon)\\b", "i"],
    ["^10\\.\\d{4,9}\\/[-._;()\\/:A-Z0-9]+$", "i"],
    ["\\p{Script=Han}", "u"],
    ["<\\/?(?:b|i|sub|sup)>", "gi"],
    ["machine.*learning", "i"],
    ["\\b(19|20)\\d{2}\\b", ""],
    ["(?<!\\w)model", "i"],
    ["\\s{2,}", ""],
    ["(?<word>\\w+)", ""],
    ["(?<year>\\d{4})-\\d{2}|\\d{2}-(?<year>\\d{4})", "d"],
  ])("/%s/%s gives the results of the host's RegExp", (source, flags) => {
    expectSame(source, flags, TEXTS);
  });

  test("replace, split and the named template give V8's text", () => {
    const pairs: [string, string, (regexp: RegExp) => unknown][] = [
      ["\\s+", "g", (regexp) => "a  b\t c".replace(regexp, " ")],
      [
        "(\\w+), (\\w+)",
        "",
        (regexp) => "Smith, John".replace(regexp, "$2 $1"),
      ],
      ["[:—]", "", (regexp) => "Title: subtitle — part: one".split(regexp, 2)],
      [
        "<\\/?(?:b|i|sub|sup)>",
        "gi",
        (regexp) => "<b>H</b><SUB>2</SUB>O".replace(regexp, ""),
      ],
      [
        "(?<word>\\w+)",
        "",
        (regexp) => "hello world".replace(regexp, "$<word>!"),
      ],
      [",", "", (regexp) => "a,b,c".split(regexp, 2 ** 32 + 1)],
    ];
    for (const [source, flags, call] of pairs) {
      const original = v8(source, flags);
      expect(call(accepted(original))).toEqual(call(original));
    }
  });
});

const ATTACK_LENGTH = 1_000_000;

/** V8 takes minutes on 40 characters of the attack text; re2js took up to 230 ms on 1,000,000 characters at a load average of 34 on 12 cores. */
const CALL_BOUND_MS = 1000;

function attack(unit: string, last: string): string {
  return (
    unit.repeat(Math.floor((ATTACK_LENGTH - last.length) / unit.length)) + last
  );
}

function fastest(regexp: RegExp, call: (linear: RegExp) => unknown): number {
  let least = Number.POSITIVE_INFINITY;
  for (let run = 0; run < 3; run++) {
    const linear = accepted(regexp);
    const started = performance.now();
    call(linear);
    least = Math.min(least, performance.now() - started);
  }
  return least;
}

describe("patterns that backtrack without end in V8", () => {
  test.for<[source: string, flags: string, unit: string, last: string]>([
    ["(a+)+$", "", "a", "!"],
    ["(a|a)*$", "", "a", "!"],
    ["(a|aa)+$", "", "a", "!"],
    ["^(\\w+\\s?)+$", "", "a", "!"],
    ["^(([a-z])+.)+[A-Z]([a-z])+$", "", "a", "!"],
    ["^(.*a){12}$", "", "a", "!"],
    ["(x+x+)+y", "", "x", "!"],
    ["^(\\d+|\\w+)*$", "", "1", "!"],
    ["^.*.*.*.*.*!$", "", "a", "x"],
    ["^(a|A)+$", "i", "a", "!"],
    ["(a|b)*a(a|b){20}$", "", "ab", "c"],
  ])(
    "/%s/%s runs each call on the attack text within the bound",
    async ([source, flags, unit, last], { annotate }) => {
      const regexp = v8(source, flags);
      const text = attack(unit, last);
      const times = {
        test: fastest(regexp, (linear) => linear.test(text)),
        replace: fastest(regexp, (linear) => text.replace(linear, "x")),
        split: fastest(regexp, (linear) => text.split(linear)),
      };
      await annotate(
        JSON.stringify(times, (_key, value: unknown) =>
          typeof value === "number" ? Math.round(value) : value,
        ),
      );
      expect(times.test).toBeLessThan(CALL_BOUND_MS);
      expect(times.replace).toBeLessThan(CALL_BOUND_MS);
      expect(times.split).toBeLessThan(CALL_BOUND_MS);
    },
  );

  test.each([
    ["^(a|a)*\\1$", "it holds a backreference (\\1)"],
    ["^(?=(a+)+$)", "it holds a lookahead ((?=(a+)+$))"],
  ])("/%s/ is unsupported", (source, clause) => {
    expect(linearRegExp(source, "")).toEqual({ unsupported: clause });
  });
});

describe("unsupported patterns", () => {
  test.each([
    ["a", "v", "it has the v flag"],
    ["(a)\\1", "", "it holds a backreference (\\1)"],
    ["a(?!b)", "", "it holds a lookahead ((?!b))"],
    ["(?<=(a))b", "", "it holds a capture group inside a lookbehind ((a))"],
    ["a{1001}", "", "it repeats a part more than 1,000 times (a{1001})"],
    ["(?:a*)*", "", "it repeats a part that can match empty text ((?:a*)*)"],
    ["(a?)?b", "", "it repeats a part that can match empty text ((a?)?)"],
    [
      "(?:(a)|b)+",
      "",
      "a repetition can leave out its capture group (a) ((?:(a)|b)+)",
    ],
    ["\\bs", "iu", "it has \\b with the i and u flags"],
    [
      "(?-i:a)|\\W",
      "iu",
      "with the i and u flags, it has \\W after a group that turns off the i flag",
    ],
    [
      "\\uD83D",
      "",
      "without the u flag, it names a surrogate code unit or a private-use character from U+E000 to U+E7FF (\\uD83D)",
    ],
    [
      "^a\\n",
      "m",
      "with the m flag, it tells the line ends \\n, \\r, U+2028 and U+2029 apart (\\n)",
    ],
    [
      "[a-z]{1,300}",
      "",
      `its program has 601 instructions, above the limit of ${PROGRAM_LIMIT}`,
    ],
  ])("/%s/%s is unsupported", (source, flags, clause) => {
    v8(source, flags);
    expect(linearRegExp(source, flags)).toEqual({ unsupported: clause });
  });
});

test("limits Unicode expansion even before a long program reaches RE2", () => {
  const letters = "\\p{L}".repeat(818);
  expect(linearRegExp(letters, "iu")).toEqual({
    unsupported:
      "its Unicode properties expand beyond the limit of 32768 ranges",
  });
  expect(accepted(v8(`[${letters}]`, "iu")).test("字")).toBe(true);
});

describe("character sets equal the host's on every code point", () => {
  const units = Array.from({ length: 0x10 }, (_, block) =>
    String.fromCharCode(
      ...Array.from({ length: 0x1000 }, (_, low) => block * 0x1000 + low),
    ),
  ).join("");
  const points = Array.from({ length: 0x110 }, (_, block) =>
    String.fromCodePoint(
      ...Array.from(
        { length: 0x1000 },
        (_, low) => block * 0x1000 + low,
      ).filter((point) => point < 0xd800 || point > 0xdfff),
    ),
  ).join("");

  test.each([
    [".", ""],
    [".", "s"],
    ["\\s", ""],
    ["\\S", ""],
    ["\\w", "i"],
    ["\\W", "i"],
    ["[^\\s\\d]", "i"],
  ])("/%s/%s over each code unit", (source, flags) => {
    const original = v8(`(?:${source})+`, `${flags}g`);
    expect(units.replace(accepted(original), "#")).toBe(
      units.replace(original, "#"),
    );
  });

  test.each([
    [".", "u"],
    [".", "su"],
    ["\\s", "u"],
    ["\\S", "u"],
    ["\\w", "iu"],
    ["\\W", "iu"],
    ["\\p{L}", "u"],
    ["\\p{gc=Letter}", "u"],
    ["\\p{Gr_Base}", "u"],
    ["\\P{scx=Hira}", "u"],
    ["\\p{space}", "u"],
    ["\\p{Lu}", "iu"],
    ["\\P{Ll}", "iu"],
    ["\\p{Script=Han}", "u"],
    ["\\p{Script_Extensions=Latin}", "u"],
    ["\\p{Emoji_Presentation}", "u"],
    ["[^\\p{N}a-z]", "iu"],
  ])("/%s/%s over each code point", (source, flags) => {
    const original = v8(`(?:${source})+`, `${flags}g`);
    expect(points.replace(accepted(original), "#")).toBe(
      points.replace(original, "#"),
    );
  });

  test("no code point above U+1FFFF has a case mapping", () => {
    const cased: number[] = [];
    for (let point = 0x20000; point <= 0x10ffff; point++) {
      const text = String.fromCodePoint(point);
      if (text.toLowerCase() !== text || text.toUpperCase() !== text)
        cased.push(point);
    }
    expect(cased).toEqual([]);
  });

  function escape(point: number, unicode: boolean): string {
    const hex = point.toString(16);
    return unicode ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
  }

  function v8Classes(unicode: boolean): number[][] {
    const candidates: number[] = [];
    for (let point = 0; point <= (unicode ? 0x1ffff : 0xffff); point++) {
      const text = String.fromCodePoint(point);
      if (text.toLowerCase() !== text || text.toUpperCase() !== text)
        candidates.push(point);
    }
    const haystack = String.fromCodePoint(...candidates);
    const seen = new Set<number>();
    const classes: number[][] = [];
    for (const point of candidates) {
      if (seen.has(point)) continue;
      const members = Array.from(
        haystack.matchAll(
          v8(`[${escape(point, unicode)}]`, unicode ? "giu" : "gi"),
        ),
        ([match]) => match.codePointAt(0) ?? 0,
      );
      for (const member of members) seen.add(member);
      if (members.length > 1) classes.push(members);
    }
    return classes;
  }

  test.each([
    ["i", false],
    ["iu", true],
  ])(
    "the i flag of /.../%s folds each code point as the host does",
    (flags, unicode) => {
      const classes = v8Classes(unicode);
      const haystack = unicode ? points : units;
      for (const members of classes) {
        const first = accepted(
          v8(`^[${escape(members[0] ?? 0, unicode)}]$`, flags),
        );
        for (const member of members)
          expect(first.test(String.fromCodePoint(member))).toBe(true);
      }
      for (let bit = 0; bit < 17; bit++) {
        const chosen = classes.filter(
          (members) => ((Math.min(...members) >> bit) & 1) === 1,
        );
        const source = `[${chosen
          .flat()
          .map((point) => escape(point, unicode))
          .join("")}]+`;
        const original = v8(source, `${flags}g`);
        expect(haystack.replace(accepted(original), "#"), `bit ${bit}`).toBe(
          haystack.replace(original, "#"),
        );
      }
    },
  );
});

describe("the calls of the host that run exec", () => {
  test("the species constructor, which matchAll calls, makes a copy that reuses the program", () => {
    const linear = accepted(/,\s*/g);
    const Species = (linear.constructor as RegExpConstructor)[Symbol.species];
    const sticky = new Species(linear, "gy");
    expect(sticky.flags).toBe("gy");
    sticky.lastIndex = 1;
    expect(sticky.exec("a, b")?.index).toBe(1);
    expect(() => new Species(linear, "gi")).toThrow(TypeError);
  });

  test("a sticky exec reads the text before lastIndex for ^, \\b and a lookbehind", () => {
    for (const regexp of [/^b/y, /\bb/y, /(?<=a)b/y, /\Bb/y]) {
      const linear = accepted(regexp);
      linear.lastIndex = 1;
      regexp.lastIndex = 1;
      expect(shape(linear.exec("ab"))).toEqual(shape(regexp.exec("ab")));
    }
  });

  test("with the u flag, a lastIndex inside a surrogate pair starts at the pair", () => {
    const text = `${String.fromCodePoint(0x1f600)}x`;
    for (const regexp of [/./gu, /./uy]) {
      const linear = accepted(regexp);
      linear.lastIndex = 1;
      regexp.lastIndex = 1;
      expect([shape(linear.exec(text)), linear.lastIndex]).toEqual([
        shape(regexp.exec(text)),
        regexp.lastIndex,
      ]);
    }
  });

  test("a call on a text equal to the text of the call before compares the two texts once, not at each match", () => {
    const calls: [RegExp, (linear: RegExp, text: string) => unknown][] = [
      [/a/g, (linear, text) => text.replace(linear, "")],
      [/a/g, (linear, text) => text.replace(linear, (found) => found)],
      [/a/, (linear, text) => text.split(linear)],
      [/a/, (linear, text) => linear.test(text)],
    ];
    for (const [regexp, call] of calls) {
      const linear = accepted(regexp);
      call(linear, "a".repeat(1000).repeat(10));
      const before = textCompares();
      call(linear, "a".repeat(1000).repeat(10));
      expect(textCompares() - before, String(regexp)).toBe(1);
    }
  });

  test("split stays linear on a text of 1,000,000 characters with matches far apart", () => {
    const text = `${"a".repeat(ATTACK_LENGTH / 2)},${"a".repeat(ATTACK_LENGTH / 2)}`;
    const ms = fastest(/,/, (linear) => text.split(linear));
    expect(ms).toBeLessThan(CALL_BOUND_MS);
  });
});

test("re2js is 2.10.0, whose RE2 matchWithGroup runs an unanchored search from an index", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL("../package.json", import.meta.resolve("re2js")),
      "utf8",
    ),
  ) as { version: string };
  expect(manifest.version).toBe("2.10.0");
  const re2 = RE2JS.compile("\\bb").re2();
  expect(re2.matchWithGroup("a b", 2, 3, 0, 0)[0]).toBe(true);
  expect(re2.matchWithGroup("ab", 1, 2, 0, 0)[0]).toBe(false);
});

test("charges both slots of each additional capture at every NFA copy", () => {
  const engine = RE2JS.compile("(a)|(a)").re2();
  const text = "a".repeat(50_000);
  function steps(groups: number) {
    let units = 0;
    const matched = meteredSearches(
      {
        charge: (n) => {
          units += n;
        },
      },
      () => engine.matchWithGroup(text, 0, text.length, 1, groups)[0] === true,
    );
    expect(matched).toBe(true);
    return units;
  }
  // Two anchored alternatives, the shared MATCH instruction and the final match copy.
  expect(steps(3) - steps(1)).toBe(2 * 2 * 4);
});

/** mulberry32. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The characters where V8 and RE2 can differ: case, white space, line ends, surrogates. */
const HARD = [
  ...[
    0x61, 0x41, 0x73, 0x53, 0x17f, 0x6b, 0x4b, 0x212a, 0x20, 0xa0, 0x3000, 0x09,
    0x0a, 0x0d, 0x2028, 0x2029, 0x1f600, 0x6f22, 0x31, 0x5f, 0x2d, 0x2e, 0xe9,
  ].map((point) => String.fromCodePoint(point)),
  String.fromCharCode(0xd83d),
];
const SYNTAX = new Set("\\^$.|?*+()[]{}/-");
const ESCAPES: Record<string, string> = {
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};
const RANGES = [
  ["a", "z"],
  ["A", "Z"],
  ["0", "9"],
  ["k", "s"],
  ["\\t", "\\r"],
  [String.fromCodePoint(0xe0), String.fromCodePoint(0xff)],
];
const SETS = ["\\d", "\\w", "\\s", "\\D", "\\W", "\\S"];
const PROPERTIES = ["\\p{L}", "\\p{Lu}", "\\P{Ll}", "\\p{Script=Han}"];
const FLAG_SET = ["g", "i", "s", "u", "y", "d"];
const MODIFIERS = ["i", "-i", "s", "-s", "m", "-m", "i-s", "ms-i"];

class PatternMaker {
  #names = 0;
  readonly random: () => number;
  readonly unicode: boolean;

  constructor(random: () => number, unicode: boolean) {
    this.random = random;
    this.unicode = unicode;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.random() * items.length)] as T;
  }

  literal(inClass: boolean): string {
    const character = this.pick(HARD);
    if (character in ESCAPES) return ESCAPES[character] ?? character;
    return SYNTAX.has(character) || (inClass && character === "^")
      ? `\\${character}`
      : character;
  }

  characterClass(): string {
    const items: string[] = [];
    for (let count = 1 + Math.floor(this.random() * 3); count > 0; count--) {
      const roll = this.random();
      if (roll < 0.4) items.push(this.literal(true));
      else if (roll < 0.7) items.push(this.pick(RANGES).join("-"));
      else
        items.push(this.pick(this.unicode && roll > 0.9 ? PROPERTIES : SETS));
    }
    return `[${this.random() < 0.3 ? "^" : ""}${items.join("")}]`;
  }

  quantifier(): string {
    const lazy = this.random() < 0.3 ? "?" : "";
    const low = Math.floor(this.random() * 3);
    const high = low + Math.floor(this.random() * 3);
    return (
      this.pick(["*", "+", "?", `{${low}}`, `{${low},}`, `{${low},${high}}`]) +
      lazy
    );
  }

  element(depth: number): [source: string, quantifiable: boolean] {
    const roll = this.random();
    if (depth <= 0 || roll < 0.35) return [this.literal(false), true];
    if (roll < 0.45) return [this.characterClass(), true];
    if (roll < 0.52) return [".", true];
    if (roll < 0.6)
      return [this.pick(this.unicode ? [...SETS, ...PROPERTIES] : SETS), true];
    if (roll < 0.68) return [this.pick(["^", "$", "\\b", "\\B"]), false];
    if (roll < 0.72) return [`(?:${this.alternation(depth - 1)})`, true];
    if (roll < 0.76)
      return [
        `(?${this.pick(MODIFIERS)}:${this.alternation(depth - 1)})`,
        true,
      ];
    if (roll < 0.86) return [`(${this.alternation(depth - 1)})`, true];
    if (roll < 0.92) {
      const name = `n${this.#names++}`;
      return [`(?<${name}>${this.alternation(depth - 1)})`, true];
    }
    return [
      `(?<${this.random() < 0.5 ? "=" : "!"}${this.alternation(depth - 1)})`,
      false,
    ];
  }

  sequence(depth: number): string {
    let out = "";
    for (let count = 1 + Math.floor(this.random() * 3); count > 0; count--) {
      const [element, quantifiable] = this.element(depth);
      out +=
        quantifiable && this.random() < 0.35
          ? element + this.quantifier()
          : element;
    }
    return out;
  }

  alternation(depth: number): string {
    const parts = [this.sequence(depth)];
    while (this.random() < 0.25) parts.push(this.sequence(depth));
    return parts.join("|");
  }
}

function text(
  random: () => number,
  alphabet: readonly string[] = HARD,
): string {
  let out = "";
  for (let count = Math.floor(random() * 9); count > 0; count--)
    out += alphabet[Math.floor(random() * alphabet.length)];
  return out;
}

/** So that more parts of the pattern match. */
function textFor(random: () => number, source: string): string {
  const named = HARD.filter((character) => source.includes(character));
  return text(random, named.length > 0 ? named : HARD);
}

function ruleOf(clause: string): string {
  return clause
    .replace(/ \(.*\)$/su, "")
    .replace(/^its program has \d+/u, "its program has N");
}

describe("differential property test", () => {
  test("each supported generated pattern gives the results of the host's RegExp", async ({
    annotate,
  }) => {
    const random = seeded(20_261_212);
    const unsupported = new Map<string, number>();
    let generated = 0;
    let supported = 0;
    for (let attempt = 0; generated < 2600; attempt++) {
      const flags =
        FLAG_SET.filter((_, bit) => ((attempt >> bit) & 1) === 1).join("") +
        (((attempt >> 6) & 1) === 1 ? "m" : "");
      const source = new PatternMaker(random, flags.includes("u")).alternation(
        2 + (attempt % 2),
      );
      try {
        v8(source, flags);
      } catch {
        continue;
      }
      generated += 1;
      const texts = [
        "",
        text(random),
        text(random),
        textFor(random, source),
        textFor(random, source),
      ];
      const linear = linearRegExp(source, flags);
      if (!(linear instanceof RegExp)) {
        const rule = ruleOf(linear.unsupported);
        unsupported.set(rule, (unsupported.get(rule) ?? 0) + 1);
        continue;
      }
      supported += 1;
      for (const variant of new Set([
        flags,
        flags.includes("g") ? flags.replace("g", "") : `${flags}g`,
      ]))
        for (const sample of texts)
          expect(
            observe(accepted(v8(source, variant)), sample),
            `/${source}/${variant} on ${JSON.stringify(sample)}`,
          ).toStrictEqual(observe(v8(source, variant), sample));
    }
    const shares = Object.fromEntries(
      [...unsupported].map(([rule, count]) => [
        rule,
        `${((100 * count) / generated).toFixed(1)} %`,
      ]),
    );
    await annotate(
      JSON.stringify({ generated, supported, unsupported: shares }),
    );
    expect(supported).toBeGreaterThan(generated / 2);
  }, 120_000);
});
