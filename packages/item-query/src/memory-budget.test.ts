import { expect, it } from "vitest";

import { workItem } from "./__fixtures__/work-cases.ts";
import { fieldDefinition } from "./fields.ts";
import { evaluate } from "./filter-evaluate.ts";
import {
  GLOBAL_FUNCTIONS,
  invoke,
  METHOD_ENTRIES,
  methodOf,
} from "./filter-functions.ts";
import { planFilter } from "./filter-plan.ts";
import type { FilterValue } from "./filter-values.ts";
import { joinText } from "./filter-values.ts";
import { formulaValue } from "./formulas.ts";
import { linearRegExp } from "./linear-regexp.ts";
import { ItemQueryMemoryLimit, MemoryBudget } from "./memory-budget.ts";

const now = Temporal.Instant.from("2024-07-15T12:00:00Z");
const clock = (bytes: number) => ({
  now,
  timeZone: "UTC",
  work: { charge: () => {}, memory: new MemoryBudget(bytes) },
});
const date = { type: "date", precision: "instant", instant: now } as const;
const list = ["a", "b"];
const cases: readonly [string, FilterValue, readonly FilterValue[]][] = [
  ["function.list", null, ["x"]],
  ["function.now", null, []],
  ["function.today", null, []],
  ["function.date", null, ["2024"]],
  ["function.duration", null, ["7d"]],
  ["number.toFixed", 1, [3]],
  ["string.repeat", "a", [3]],
  ["string.lower", "A", []],
  ["string.fold", "Ł", []],
  ["string.title", "a b", []],
  ["string.trim", " b ", []],
  ["string.reverse", "ab", []],
  ["string.slice", "ab", [1]],
  ["string.split", "abc", [""]],
  ["string.replace", "a", ["a", "b"]],
  ["string.containsAny", "abc", ["a", "b"]],
  ["string.containsAll", "abc", ["a", "b"]],
  ["string.icontains", "abc", ["a"]],
  ["list.icontains", list, ["a"]],
  ["list.within", list, ["a"]],
  ["list.named", list, ["a b"]],
  ["list.containsAny", list, [list]],
  ["list.containsAll", list, [list]],
  ["list.flat", [list, list], []],
  ["list.join", list, ["-"]],
  ["list.reverse", list, []],
  ["list.slice", list, [1]],
  ["list.sort", list, []],
  ["list.unique", list, []],
  ["any.toString", list, []],
  ["date.date", date, []],
  ["date.time", date, []],
  ["date.relative", date, []],
  ["date.format", date, ["YYYY"]],
];

const definitions = [
  ...GLOBAL_FUNCTIONS.values(),
  ...METHOD_ENTRIES.map(([, , definition]) => definition),
];

it("covers every value builder in the registry", () => {
  const covered = new Set([
    ...cases.map(([key]) => key),
    "list.map",
    "list.filter",
  ]);
  const builders = definitions.filter(
    ({ returns }) =>
      returns === "list" ||
      returns === "string" ||
      returns === "date" ||
      returns === "duration",
  );
  expect(builders.filter(({ rateKey }) => !covered.has(rateKey))).toEqual([]);
});

it.each(cases)("%s reserves memory at the primitive", (key, subject, args) => {
  const definition = definitions.find((entry) => entry.rateKey === key)!;
  const call = (bytes: number) =>
    invoke(definition, { name: key, subject, args }, clock(bytes));
  expect(() => call(0)).toThrow(ItemQueryMemoryLimit);
  expect(() => call(100_000)).not.toThrow();
});

it.each(["split", "replace"])(
  "reserves regexp %s output and capture storage",
  (name) => {
    const regexp = linearRegExp("(.)", "g");
    if (!(regexp instanceof RegExp)) throw Error("invalid test pattern");
    const pattern = { type: "regexp", regexp } as const;
    expect(() =>
      invoke(
        methodOf("string", name)!,
        {
          name,
          subject: "abc",
          args: name === "split" ? [pattern] : [pattern, "$1$1"],
        },
        clock(128),
      ),
    ).toThrow(ItemQueryMemoryLimit);
  },
);

it.each([
  ["[key]", 0],
  ["key + key", 0],
  ["[key] + [key]", 160],
  ["key[title]", 0],
  ["[key].map(index)", 144],
  ["[key].filter(true)", 144],
  ['[key].reduce(acc + value, "")', 160],
  ['today() + duration("7d")', 656],
  ['today() - duration("7d")', 656],
] as const)(
  "reserves the result of %s after its operands",
  (filter, operandBytes) => {
    const plan = planFilter(filter);
    if ("kind" in plan) throw Error(plan.kind);
    expect(() =>
      evaluate(plan.root, workItem({}), clock(operandBytes)),
    ).toThrow(ItemQueryMemoryLimit);
  },
);

it.each(["creators", "firstAuthor", "creatorLine", "tags"])(
  "%s reserves projected records before building them",
  (field) => {
    const item = workItem({ creators: ["Ada Lovelace"], tags: ["math"] });
    expect(() => fieldDefinition(field)!.read(item, clock(191).work)).toThrow(
      ItemQueryMemoryLimit,
    );
  },
);

it("reuses stored values until the row ends", () => {
  const { work } = clock(1024);
  const item = workItem({ creators: ["Ada Lovelace"] });
  for (const name of ["creators", "firstAuthor"]) {
    const field = fieldDefinition(name)!.filter!;
    const value = field.read(item, work);
    expect(field.read(item, work)).toBe(value);
    work.memory.releaseRow();
    expect(field.read(item, work)).not.toBe(value);
    work.memory.releaseRow();
  }
});

it.each([
  'key.repeat(20).split("").map(value.repeat(1000).length).length',
  'key.repeat(20).split("").reduce(acc + [value], []).length',
  'key.repeat(20).split("").reduce(acc + value, "").length',
])("drops the previous step's intermediates in %s", (filter) => {
  const plan = planFilter(filter);
  if ("kind" in plan) throw Error(plan.kind);
  expect(evaluate(plan.root, workItem({}), clock(16384))).toBe(160);
});

function unreadChild() {
  const child: FilterValue[] = [];
  child.length = 1000;
  Object.defineProperty(child, 0, {
    get() {
      throw Error("read before admission");
    },
  });
  return child;
}

it("reserves all flat slots before copying even the first child", () => {
  const child = unreadChild();
  const flat = methodOf("list", "flat")!;
  const run = () =>
    flat.call([child, child], [], {
      clock: clock(32063),
      chargeRescan: () => {},
    });
  expect(run).toThrow(ItemQueryMemoryLimit);
});

it("charges the exact flattened count and the UTF-16 units of nested joins", () => {
  const flat = methodOf("list", "flat")!;
  expect(
    flat.call([list, list], [], { clock: clock(128), chargeRescan: () => {} }),
  ).toEqual([...list, ...list]);
  const join = (text: string) =>
    joinText(
      [[text], [text]],
      { separator: "-", callee: "join" },
      clock(236).work,
    );
  expect(join("a")).toBe("a-a");
  expect(() => join("😀".repeat(100))).toThrow(ItemQueryMemoryLimit);
});

it("counts each projected occurrence of shared text and inner lists", () => {
  const nested = ["x".repeat(1000)];
  expect(() => formulaValue([nested, nested], clock(8000).work)).toThrow(
    ItemQueryMemoryLimit,
  );
});

it("keeps retained groups charged across rows", () => {
  const memory = new MemoryBudget(1024);
  memory.retainGroup("a");
  memory.charge("list", 10);
  memory.releaseScratch();
  memory.retainMatch(["x"]);
  memory.dropMatch(["x"]);
  memory.retainMatch(["y"]);
  expect(() => memory.retainGroup("b")).toThrow(ItemQueryMemoryLimit);
});

it("refuses nested join slots before reading a child", () => {
  const child = unreadChild();
  expect(() =>
    joinText([child], { separator: "", callee: "join" }, clock(1024).work),
  ).toThrow(ItemQueryMemoryLimit);
});

it("admits a small slice and a sparse split of a long field", () => {
  const subject = "x".repeat(200_000);
  const slice = methodOf("string", "slice")!;
  const split = methodOf("string", "split")!;
  expect(
    invoke(slice, { subject, name: "slice", args: [-5, -2] }, clock(64)),
  ).toBe("xxx");
  expect(
    invoke(split, { subject, name: "split", args: [","] }, clock(1_000_000)),
  ).toEqual([subject]);
});
