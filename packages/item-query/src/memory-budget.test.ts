import { expect, it } from "vitest";

import { workItem } from "./__fixtures__/work-cases.ts";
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
const list = ["a", "b"];
const cases: readonly [string, FilterValue, readonly FilterValue[]][] = [
  ["function.list", null, ["x"]],
  ["string.repeat", "a", [3]],
  ["string.lower", "A", []],
  ["string.fold", "Ł", []],
  ["string.title", "a b", []],
  ["string.split", "abc", [""]],
  ["string.replace", "a", ["a", "b"]],
  ["list.flat", [list, list], []],
  ["list.join", list, ["-"]],
  ["any.toString", list, []],
];

const definitions = [
  ...GLOBAL_FUNCTIONS.values(),
  ...METHOD_ENTRIES.map(([, , definition]) => definition),
];

it("classifies each list and text builder in the registry", () => {
  const bounded = [
    "number.toFixed",
    "string.trim",
    "string.reverse",
    "string.slice",
    "list.reverse",
    "list.slice",
    "list.sort",
    "list.unique",
    "list.filter",
    "date.time",
    "date.relative",
    "date.format",
  ];
  const builders = definitions
    .filter(({ returns }) => returns === "list" || returns === "string")
    .map(({ rateKey }) => rateKey);
  expect(new Set(builders)).toEqual(
    new Set([...bounded, "list.map", ...cases.map(([key]) => key)]),
  );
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
  ["[key].map(index)", 80],
  ['[key].reduce(acc + value, "")', 80],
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

it.each([
  'creators.named("Ada")',
  'creators.icontains("Ada Lovelace")',
  "tags.filter(true).unique().sort().reverse().slice(1)",
  "key.trim().slice(1).reverse()",
  'date("2024").date()',
  'today() + duration("7d")',
  "/./.matches(key)",
])("does not charge bounded operations in %s", (filter) => {
  const plan = planFilter(filter);
  if ("kind" in plan) throw Error(plan.kind);
  const item = workItem({ creators: ["Ada Lovelace"], tags: ["a", "b"] });
  expect(() => evaluate(plan.root, item, clock(0))).not.toThrow();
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

it("reserves each copy of a shared child list during nested conversion", () => {
  const nested = Array<number>(1000).fill(0);
  expect(() => formulaValue([nested, nested], clock(32000).work)).toThrow(
    ItemQueryMemoryLimit,
  );
});

it("counts repeated text in a nested list before export", () => {
  const nested = ["x".repeat(1000)];
  expect(() => formulaValue([nested, nested], clock(8000).work)).toThrow(
    ItemQueryMemoryLimit,
  );
});

it("refuses nested join slots before reading a child", () => {
  const child = unreadChild();
  expect(() =>
    joinText([child], { separator: "", callee: "join" }, clock(1024).work),
  ).toThrow(ItemQueryMemoryLimit);
});

it("admits a sparse split of a long field", () => {
  const subject = "x".repeat(200_000);
  const split = methodOf("string", "split")!;
  expect(
    invoke(split, { subject, name: "split", args: [","] }, clock(1_000_000)),
  ).toEqual([subject]);
});
