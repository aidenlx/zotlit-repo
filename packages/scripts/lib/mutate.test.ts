import { describe, expect, it } from "vitest";

import { applyMutant, mutantsOf, outcomeOf } from "#mutate";

const mutated = (source: string, operator: string) =>
  mutantsOf("sample.ts", source)
    .filter((mutant) => mutant.operator === operator)
    .map((mutant) => `${mutant.line}: ${applyMutant(source, mutant)}`);

describe("remove-guard", () => {
  it("removes an if with no else whose body leaves the function or the loop", () => {
    expect(
      mutated(
        "function f(a: number) {\n  if (a < 0) return 0;\n  return a;\n}",
        "remove-guard",
      ),
    ).toEqual(["2: function f(a: number) {\n  {}\n  return a;\n}"]);
    expect(
      mutated(
        "for (const a of list) { if (!a) { log(a); continue; } use(a); }",
        "remove-guard",
      ),
    ).toEqual(["1: for (const a of list) { {} use(a); }"]);
    expect(mutated("if (a) throw new Error(m);", "remove-guard")).toEqual([
      "1: {}",
    ]);
  });

  it("keeps an if that has an else or a body that goes on", () => {
    expect(mutated("if (a) throw e; else b();", "remove-guard")).toEqual([]);
    expect(mutated("if (a) { b(); }", "remove-guard")).toEqual([]);
    expect(mutated("if (a) {}", "remove-guard")).toEqual([]);
  });
});

describe("negate-condition", () => {
  it("negates the test of an if, a ternary and a loop", () => {
    expect(mutated("if (a || b) c();", "negate-condition")).toEqual([
      "1: if (!(a || b)) c();",
    ]);
    expect(mutated("const x = a ? 1 : 2;", "negate-condition")).toEqual([
      "1: const x = !(a) ? 1 : 2;",
    ]);
    expect(mutated("while (i < n) i++;", "negate-condition")).toEqual([
      "1: while (!(i < n)) i++;",
    ]);
    expect(
      mutated("for (let i = 0; i < n; i++) f(i);", "negate-condition"),
    ).toEqual(["1: for (let i = 0; !(i < n); i++) f(i);"]);
  });

  it("gives no mutant for a loop with no test", () => {
    expect(mutated("for (;;) step();", "negate-condition")).toEqual([]);
  });
});

describe("swap-literal", () => {
  it("swaps a boolean, a number and a string", () => {
    expect(mutated("const a = true;", "swap-literal")).toEqual([
      "1: const a = false;",
    ]);
    expect(mutated("const a = false;", "swap-literal")).toEqual([
      "1: const a = true;",
    ]);
    expect(mutated("const a = 30;", "swap-literal")).toEqual([
      "1: const a = 0;",
    ]);
    expect(mutated("const a = 0;", "swap-literal")).toEqual([
      "1: const a = 1;",
    ]);
    expect(mutated('const a = "refused";', "swap-literal")).toEqual([
      '1: const a = "";',
    ]);
    expect(mutated('const a = "";', "swap-literal")).toEqual([
      '1: const a = "mutant";',
    ]);
  });

  it("keeps a module name, a type, a key and a directive", () => {
    expect(
      mutated(
        '"use strict";\nimport a from "a";\nexport * from "b";\ntype T = "t" | 1;\nconst o = { "k": v };',
        "swap-literal",
      ),
    ).toEqual([]);
  });

  it("swaps the runtime literal in a type assertion and keeps export names", () => {
    expect(
      mutated(
        'const flag = true as const; export { flag as "enabled" };',
        "swap-literal",
      ),
    ).toEqual([
      '1: const flag = false as const; export { flag as "enabled" };',
    ]);
  });

  it("names the line of each literal, after a character outside ASCII too", () => {
    const source = 'const a = "é𝄞";\n\nconst b = [1,\n  true];';
    expect(
      mutantsOf("sample.ts", source).map(({ line, replacement }) => [
        line,
        replacement,
      ]),
    ).toEqual([
      [1, '""'],
      [3, "0"],
      [4, "false"],
    ]);
    expect(applyMutant(source, mutantsOf("sample.ts", source)[2]!)).toBe(
      'const a = "é𝄞";\n\nconst b = [1,\n  false];',
    );
  });
});

describe("drop-call", () => {
  it("drops a call statement, with or without await, void and yield", () => {
    expect(mutated("save(a);", "drop-call")).toEqual(["1: {}"]);
    expect(mutated("(save(a));", "drop-call")).toEqual(["1: {}"]);
    expect(
      mutated("async function f() { await save(a); }", "drop-call"),
    ).toEqual(["1: async function f() { {} }"]);
    expect(mutated("void save(a);", "drop-call")).toEqual(["1: {}"]);
    expect(mutated("a?.save();", "drop-call")).toEqual(["1: {}"]);
    expect(mutated("function* f() { yield save(a); }", "drop-call")).toEqual([
      "1: function* f() { {} }",
    ]);
  });

  it("drops a yield* statement, which runs an Effect", () => {
    expect(
      mutated(
        "function* f() {\n  yield* closePage;\n  yield* log(a).pipe(b);\n}",
        "drop-call",
      ),
    ).toEqual([
      "2: function* f() {\n  {}\n  yield* log(a).pipe(b);\n}",
      "3: function* f() {\n  yield* closePage;\n  {}\n}",
    ]);
  });

  it("keeps a call whose value is used, a super call and an assignment", () => {
    expect(
      mutated(
        "const a = save(b);\nclass A extends B { constructor() { super(); } }\nc = 1;\nfunction* f() { return yield* d; }",
        "drop-call",
      ),
    ).toEqual([]);
  });
});

describe("mutantsOf", () => {
  it("gives the mutants in the order of the source and refuses text that does not parse", () => {
    expect(
      mutantsOf("sample.ts", 'if (a) throw "x";\nsave(1);').map(
        ({ operator, line }) => `${line} ${operator}`,
      ),
    ).toEqual([
      "1 remove-guard",
      "1 negate-condition",
      "1 swap-literal",
      "2 drop-call",
      "2 swap-literal",
    ]);
    expect(() => mutantsOf("sample.ts", "const = ;")).toThrow(
      "sample.ts does not parse",
    );
  });
});

describe("outcomeOf", () => {
  it("counts a signal as a runner error even with a failed test", () => {
    for (const exitCode of [null, 143])
      expect(outcomeOf({ exitCode, timedOut: false, failed: 1 })).toBe("error");
  });

  it("counts a mutant as killed only when the report names a failed test or test file", () => {
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: 2 })).toBe(
      "killed",
    );
    expect(outcomeOf({ exitCode: 0, timedOut: false, failed: 0 })).toBe(
      "survived",
    );
    expect(outcomeOf({ exitCode: 0, timedOut: false, failed: undefined })).toBe(
      "error",
    );
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: 0 })).toBe(
      "error",
    );
    expect(outcomeOf({ exitCode: 1, timedOut: false, failed: undefined })).toBe(
      "error",
    );
    expect(
      outcomeOf({ exitCode: null, timedOut: true, failed: undefined }),
    ).toBe("timeout");
  });
});

it("removes a braced return and a break guard and negates a do-while condition", () => {
  expect(
    mutated("function f(x) { if (x) { return; } }", "remove-guard"),
  ).toEqual(["1: function f(x) { {} }"]);
  expect(mutated("while (x) { if (y) break; }", "remove-guard")).toEqual([
    "1: while (x) { {} }",
  ]);
  expect(mutated("do work(); while (ready);", "negate-condition")).toEqual([
    "1: do work(); while (!(ready));",
  ]);
});

it("keeps static module names, attributes and import-equals specifiers", () => {
  const source = `import data from "./data.json" with { type: "json" };
import { "a" as b } from "m";
import legacy = require("legacy");
export { b as "alias" };
export { "field" as value } from "m" with { type: "json" };
export * as "all" from "m" with { type: "json" };`;
  expect(mutantsOf("mod.ts", source)).toEqual([]);
});

it("swaps the argument of a require call", () => {
  expect(mutated('require("x");', "swap-literal")).toEqual(['1: require("");']);
});

it("mutates dynamic imports and exported runtime expressions", () => {
  const source = 'export const value = import("x"); export default true;';
  expect(mutated(source, "swap-literal")).toEqual([
    '1: export const value = import(""); export default true;',
    '1: export const value = import("x"); export default false;',
  ]);
});

it("preserves class member names and mutates a computed key and field initializers", () => {
  const source =
    'class C { "a" = 1; "b"() {} accessor "c" = 2; } const map = { ["d"]: value };';
  expect(
    mutantsOf("members.ts", source).map(({ start, end }) =>
      source.slice(start, end),
    ),
  ).toEqual(["1", "2", '"d"']);
});

it("keeps JSX text and skips declared code but mutates a runtime class base", () => {
  expect(mutantsOf("view.tsx", "const view = <div>hello</div>;")).toEqual([]);
  const source =
    'declare const x = true; declare namespace A { const y = "text"; } class C extends factory(true) {}';
  expect(mutated(source, "swap-literal")).toEqual([
    '1: declare const x = true; declare namespace A { const y = "text"; } class C extends factory(false) {}',
  ]);
  for (const ext of ["d.ts", "d.cts", "d.mts"])
    expect(mutantsOf(`types.${ext}`, "export const flag = true;")).toEqual([]);
});

it("uses one-based UTF-16 columns and all ECMAScript line terminators", () => {
  const source =
    '\uFEFFconst a = "𝄞";\rconst b = 2;\r\n\nconst c = 3;\u2028const d = 4;\u2029const e = 5;';
  expect(
    mutantsOf("lines.ts", source).map(({ line, column }) => [line, column]),
  ).toEqual([
    [1, 12],
    [2, 11],
    [4, 11],
    [5, 11],
    [6, 11],
  ]);
  expect(
    mutantsOf("lines.ts", "42;\ntrue && 1;").map(({ line, column }) => [
      line,
      column,
    ]),
  ).toEqual([
    [2, 1],
    [2, 9],
  ]);
});

it("counts a single reported failure as killed", () => {
  expect(outcomeOf({ exitCode: 1, timedOut: false, failed: 1 })).toBe("killed");
});
