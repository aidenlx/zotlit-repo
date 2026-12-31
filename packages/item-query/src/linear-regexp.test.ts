import { RE2JS } from "re2js";
import { describe, expect, test } from "vitest";

import { dynamicRegExp } from "@zotlit/config/regex";

import {
  FLAG_SET,
  PatternMaker,
  mulberry32,
  text,
  textFromPatternChars,
} from "./__fixtures__/patterns.ts";

import { linearRegExp, regexpRule, PROGRAM_LIMIT } from "#linear-regexp.ts";
import { meteredSearches, textCompares } from "#regexp-runtime.ts";
import tables from "#regexp-unicode.json" with { type: "json" };

const REASON = "a pattern of the differential test of linearRegExp";

function v8(source: string, flags: string): RegExp {
  return dynamicRegExp(REASON, source, flags);
}

function accepted(regexp: RegExp): RegExp {
  const linear = linearRegExp(regexp.source, regexp.flags);
  if (!(linear instanceof RegExp))
    throw new Error(`${String(regexp)} is unsupported: ${regexpRule(linear)}`);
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
    ["^.{18}$", "u"],
    ["\\b(?:climate|carbon)\\b", "i"],
    ["\\p{Script=Han}", "u"],
    ["<\\/?(?:b|i|sub|sup)>", "gi"],
    ["(?<!\\w)model", "i"],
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

const RE2_LONGEST_BACKTRACKED_TEXT = 262_144 / 2;
const ATTACK_LENGTHS = [250_000, 500_000];
const STEP_LIMIT_PER_CHARACTER = 64;

function attack(unit: string, last: string, length: number): string {
  return unit.repeat(Math.floor((length - last.length) / unit.length)) + last;
}

type Call = (linear: RegExp, text: string) => unknown;

function steps(regexp: RegExp, text: string, call: Call): number {
  const linear = accepted(regexp);
  const limit = STEP_LIMIT_PER_CHARACTER * text.length;
  let total = 0;
  meteredSearches(
    {
      charge: (units) => {
        total += units;
        if (total > limit)
          throw new Error(
            `${String(regexp)} took more than ${limit} steps on ${text.length} characters`,
          );
      },
    },
    () => call(linear, text),
  );
  return total;
}

const CALLS: Record<string, Call> = {
  test: (linear, text) => linear.test(text),
  replace: (linear, text) => text.replace(linear, "x"),
  split: (linear, text) => text.split(linear),
};

function expectLinear(regexp: RegExp, texts: readonly string[], call: Call) {
  expect(texts[0]!.length).toBeGreaterThan(RE2_LONGEST_BACKTRACKED_TEXT);
  const counts = texts.map((text) => steps(regexp, text, call));
  for (let i = 1; i < texts.length; i++) {
    const growth = texts[i]!.length / texts[i - 1]!.length;
    expect(
      counts[i],
      `${String(regexp)} grows faster than the text: ${counts[i - 1]} steps on ${texts[i - 1]!.length} characters`,
    ).toBeLessThanOrEqual(growth * counts[i - 1]!);
  }
  return counts;
}

describe("patterns that backtrack without end in V8", () => {
  test.for<[source: string, flags: string, unit: string, last: string]>([
    ["(a+)+$", "", "a", "!"],
    ["(a|a)*$", "", "a", "!"],
    ["^(.*a){12}$", "", "a", "!"],
    ["^.*.*.*.*.*!$", "", "a", "x"],
    ["^(a|A)+$", "i", "a", "!"],
    ["(a|b)*a(a|b){20}$", "", "ab", "c"],
  ])(
    "/%s/%s runs each call on the attack text in steps linear in its length",
    async ([source, flags, unit, last], { annotate }) => {
      const regexp = v8(source, flags);
      const texts = ATTACK_LENGTHS.map((length) => attack(unit, last, length));
      const counts = Object.fromEntries(
        Object.entries(CALLS).map(([name, call]) => [
          name,
          expectLinear(regexp, texts, call),
        ]),
      );
      await annotate(JSON.stringify(counts));
    },
  );

  test.each([
    ["^(a|a)*\\1$", 'it holds a backreference ("\\\\1")'],
    ["^(?=(a+)+$)", 'it holds a lookahead ("(?=(a+)+$)")'],
  ])("/%s/ is unsupported", (source, clause) => {
    expect(rejection(source, "")).toEqual(clause);
  });
});

function rejection(source: string, flags: string) {
  const result = linearRegExp(source, flags);
  if (result instanceof RegExp)
    throw new Error("Expected an unsupported pattern");
  return regexpRule(result);
}

describe("unsupported patterns", () => {
  test.each([
    ["a", "v", "it has the v flag"],
    ["(a)\\1", "", 'it holds a backreference ("\\\\1")'],
    ["a(?!b)", "", 'it holds a lookahead ("(?!b)")'],
    ["(?<=(a))b", "", 'it holds a capture group inside a lookbehind ("(a)")'],
    ["a{1001}", "", 'it repeats a part more than 1,000 times ("a{1001}")'],
    ["(?:a*)*", "", 'it repeats a part that can match empty text ("(?:a*)*")'],
    ["(a?)?b", "", 'it repeats a part that can match empty text ("(a?)?")'],
    [
      "(?:(a)|b)+",
      "",
      'a repetition can leave out its capture group "(a)" ("(?:(a)|b)+")',
    ],
    ["\\bs", "iu", 'it has "\\\\b" with the i and u flags'],
    [
      "(?-i:a)|\\W",
      "iu",
      'with the i and u flags, it has "\\\\W" after a group that turns off the i flag',
    ],
    [
      "\\uD83D",
      "",
      'without the u flag, it names a surrogate code unit or a private-use character from U+E000 to U+E7FF ("\\\\uD83D")',
    ],
    [
      "^a\\n",
      "m",
      'with the m flag, it tells the line ends \\n, \\r, U+2028 and U+2029 apart ("\\\\n")',
    ],
    [
      "[a-z]{1,300}",
      "",
      `its program has 601 instructions, above the limit of ${PROGRAM_LIMIT}`,
    ],
  ])("/%s/%s is unsupported", (source, flags, clause) => {
    v8(source, flags);
    expect(rejection(source, flags)).toEqual(clause);
  });
});

test("limits Unicode expansion even before a long program reaches RE2", () => {
  const letters = "\\p{L}".repeat(818);
  expect(linearRegExp(letters, "iu")).toEqual({
    unsupported: ["property-limit"],
  });
  expect(accepted(v8(`[${letters}]`, "iu")).test("字")).toBe(true);
});

async function ucd<T>(path: string): Promise<T> {
  const data = (await import(
    `@unicode/unicode-${tables.unicode}.0/${path}/code-points.mjs`
  )) as { default: T };
  return data.default;
}

async function foldClasses(unicode: boolean): Promise<number[][]> {
  const mappings = (path: string) => ucd<Map<number, number>>(path);
  const common = await mappings("Case_Folding/C");
  const simple = await mappings("Case_Folding/S");
  const upper = await mappings("Simple_Case_Mapping/Uppercase");
  const special = await mappings("Special_Casing/Uppercase");
  function ecmaScriptCanonicalize(point: number): number {
    if (unicode) return common.get(point) ?? simple.get(point) ?? point;
    const mapped = special.has(point) ? point : (upper.get(point) ?? point);
    return mapped > 0xffff || (point > 0x7f && mapped <= 0x7f) ? point : mapped;
  }
  const classes = Map.groupBy(
    Array.from({ length: unicode ? 0x110000 : 0x10000 }, (_, point) => point),
    ecmaScriptCanonicalize,
  );
  return [...classes.values()]
    .filter((members) => members.length > 1)
    .toSorted(([a = 0], [b = 0]) => a - b);
}

function replaceRuns(text: string, matches: (point: number) => boolean) {
  let out = "";
  let running = false;
  for (const char of text) {
    const matched = matches(char.codePointAt(0) ?? 0);
    if (!matched) out += char;
    else if (!running) out += "#";
    running = matched;
  }
  return out;
}

type Matches = (
  caseVariants: readonly number[],
  named: ReadonlySet<number>,
) => boolean;
const inside: Matches = (caseVariants, named) =>
  caseVariants.some((point) => named.has(point));
const outside: Matches = (caseVariants, named) =>
  caseVariants.some((point) => !named.has(point));

const PROPERTIES: [
  source: string,
  flags: string,
  path: string,
  matches: Matches,
][] = [
  ["\\p{L}", "u", "General_Category/Letter", inside],
  ["\\p{gc=Letter}", "u", "General_Category/Letter", inside],
  ["\\p{Gr_Base}", "u", "Binary_Property/Grapheme_Base", inside],
  ["\\P{scx=Hira}", "u", "Script_Extensions/Hiragana", outside],
  ["\\p{space}", "u", "Binary_Property/White_Space", inside],
  ["\\p{Lu}", "iu", "General_Category/Uppercase_Letter", inside],
  ["\\P{Ll}", "iu", "General_Category/Lowercase_Letter", outside],
  ["\\p{Script=Han}", "u", "Script/Han", inside],
  ["\\p{Script_Extensions=Latin}", "u", "Script_Extensions/Latin", inside],
  [
    "\\p{Emoji_Presentation}",
    "u",
    "Binary_Property/Emoji_Presentation",
    inside,
  ],
  [
    "[^\\p{N}a-z]",
    "iu",
    "General_Category/Number",
    (caseVariants, named) =>
      !caseVariants.some(
        (point) => named.has(point) || (point >= 0x61 && point <= 0x7a),
      ),
  ],
];

const hostHasTheUnicodeOfTheTables =
  process.versions.unicode === tables.unicode;

describe("character sets on every code point", () => {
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

  function expectHostSet(source: string, flags: string, haystack: string) {
    const original = v8(`(?:${source})+`, `${flags}g`);
    expect(haystack.replace(accepted(original), "#")).toBe(
      haystack.replace(original, "#"),
    );
  }

  test.each([
    [".", ""],
    [".", "s"],
    ["\\s", ""],
    ["\\S", ""],
    ["\\w", "i"],
    ["\\W", "i"],
    ["[^\\s\\d]", "i"],
  ])("/%s/%s equals the host's on each code unit", (source, flags) => {
    expectHostSet(source, flags, units);
  });

  test.each([
    [".", "u"],
    [".", "su"],
    ["\\s", "u"],
    ["\\S", "u"],
    ["\\w", "iu"],
    ["\\W", "iu"],
  ])("/%s/%s equals the host's on each code point", (source, flags) => {
    expectHostSet(source, flags, points);
  });

  test.for(PROPERTIES)(
    "/%s/%s holds the code points of the Unicode data",
    async ([source, flags, path, matches]) => {
      const named = new Set(await ucd<number[]>(path));
      const caseVariants = new Map(
        flags.includes("i")
          ? (await foldClasses(true)).flatMap((members) =>
              members.map((member) => [member, members]),
            )
          : [],
      );
      const linear = accepted(v8(`(?:${source})+`, `${flags}g`));
      expect(points.replace(linear, "#")).toBe(
        replaceRuns(points, (point) =>
          matches(caseVariants.get(point) ?? [point], named),
        ),
      );
    },
  );

  test.runIf(hostHasTheUnicodeOfTheTables).each(PROPERTIES)(
    "/%s/%s equals the host's on each code point",
    (source, flags) => {
      expectHostSet(source, flags, points);
    },
  );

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

  const FOLDS: [flags: string, unicode: boolean][] = [
    ["i", false],
    ["iu", true],
  ];

  test.each(FOLDS)(
    "the i flag of /.../%s folds each code point by the Unicode data",
    async (flags, unicode) => {
      const classes = await foldClasses(unicode);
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
        const folded = new Set(chosen.flat());
        const source = `[${[...folded]
          .map((point) => escape(point, unicode))
          .join("")}]+`;
        const linear = accepted(v8(source, `${flags}g`));
        expect(haystack.replace(linear, "#"), `bit ${bit}`).toBe(
          replaceRuns(haystack, (point) => folded.has(point)),
        );
      }
    },
  );

  test.runIf(hostHasTheUnicodeOfTheTables).each(FOLDS)(
    "the host folds /.../%s by the Unicode data",
    async (_flags, unicode) => {
      expect(v8Classes(unicode)).toEqual(await foldClasses(unicode));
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

  test("split stays linear on a text with matches far apart", () => {
    const texts = ATTACK_LENGTHS.map(
      (length) => `${"a".repeat(length / 2)},${"a".repeat(length / 2)}`,
    );
    expectLinear(/,/, texts, CALLS.split!);
  });
});

test("each search of a long text reads the text before its start", () => {
  const text = "b".repeat(1100);
  const regexp = /\Bb/g;
  expect(text.replaceAll(accepted(regexp), "")).toBe(
    text.replaceAll(regexp, ""),
  );
});

test("literal searches find matches across window boundaries and from a nonzero offset", () => {
  const text = `${"a".repeat(32)}bc${"a".repeat(288)}bc${"a".repeat(2336)}bc`;
  for (const regexp of [/abc/g, /abc\b/g, v8("ab(c)", "g")]) {
    expect(observe(accepted(regexp), text)).toStrictEqual(
      observe(regexp, text),
    );
  }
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

describe("differential property test", () => {
  test("each supported generated pattern gives the results of the host's RegExp", async ({
    annotate,
  }) => {
    const random = mulberry32(20_261_212);
    const unsupported = new Map<string, number>();
    let generated = 0;
    let supported = 0;
    for (let attempt = 0; generated < 2600; attempt++) {
      const flags = FLAG_SET.filter(
        (_, bit) => ((attempt >> bit) & 1) === 1,
      ).join("");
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
        textFromPatternChars(random, source),
        textFromPatternChars(random, source),
      ];
      const linear = linearRegExp(source, flags);
      if (!(linear instanceof RegExp)) {
        const rule = linear.unsupported[0];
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
