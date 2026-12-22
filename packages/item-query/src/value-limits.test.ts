import { expect, it } from "vitest";

import { workItem } from "./__fixtures__/work-cases.ts";
import { evaluate } from "./filter-evaluate.ts";
import {
  GLOBAL_FUNCTIONS,
  METHOD_ENTRIES,
  methodOf,
} from "./filter-functions.ts";
import { planFilter } from "./filter-plan.ts";
import type { FilterValue } from "./filter-values.ts";
import { joinText } from "./filter-values.ts";
import { formulaValue } from "./formulas.ts";
import {
  GROWTH_OPERATIONS,
  ItemQueryMemoryLimit,
  valueLimits,
} from "./value-limits.ts";

const clock = (elements: number, bytes: number) => ({
  now: Temporal.Instant.from("2024-07-15T12:00:00Z"),
  timeZone: "UTC",
  work: { charge: () => {}, valueLimits: valueLimits(elements, bytes) },
});

const cases = [
  ["function.list", "list(key)", [0, 16]],
  ["string.repeat", "key.repeat(2)", [1, 30]],
  ["string.lower", "key.lower()", [1, 14]],
  ["string.fold", "key.fold()", [1, 14]],
  ["string.title", "key.title()", [1, 14]],
  ["string.split", 'key.split("")', [7, 16]],
  ["string.split", 'key.split("!")', [1, 14]],
  ["string.split", "key.split(/(.)/)", [9, 16]],
  ["string.replace", 'key.replace("", "x")', [10, 32]],
  ["string.replace", 'key.replace(/(.)/g, "$1$1")', [16, 30]],
  ["list.flat", "[tags, tags].flat()", [3, 16]],
  ["list.join", 'tags.join("-")', [3, 4]],
  ["any.toString", "tags.toString()", [3, 6]],
  ["list.map", "tags.map(key)", [2, 30]],
  ["list.map", "tags.map(tags)", [5, 8]],
  ["list literal", "[key]", [0, 16]],
  ["list + list", "tags + tags", [3, 16]],
  ["text + text", "key + key", [1, 30]],
] as const;

it("classifies every list and text builder in the registry", () => {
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
  const builders = [
    ...GLOBAL_FUNCTIONS.values(),
    ...METHOD_ENTRIES.map(([, , definition]) => definition),
  ]
    .filter(({ returns }) => returns === "list" || returns === "string")
    .map(({ rateKey }) => rateKey);
  const growing = new Set([...cases.map(([key]) => key), "formula list"]);
  expect(growing).toEqual(new Set(GROWTH_OPERATIONS));
  expect(new Set(builders)).toEqual(
    new Set([...bounded, ...[...growing].filter((key) => key.includes("."))]),
  );
});

it.each(cases)(
  "%s checks one result of %s",
  (_name, filter, [elements, bytes]) => {
    const plan = planFilter(filter);
    if ("kind" in plan) throw Error(plan.kind);
    const item = workItem({ tags: ["a", "b"] });
    expect(() => evaluate(plan.root, item, clock(elements, bytes))).toThrow(
      ItemQueryMemoryLimit,
    );
    expect(() => evaluate(plan.root, item, clock(100, 100))).not.toThrow();
  },
);

it("checks the full flat and join lengths before reading a child", () => {
  const child: FilterValue[] = [];
  child.length = 1000;
  Object.defineProperty(child, 0, {
    get() {
      throw Error("read before admission");
    },
  });
  const context = { clock: clock(1999, 10000), chargeRescan: () => {} };
  expect(() =>
    methodOf("list", "flat")!.call([child, child], [], context),
  ).toThrow(ItemQueryMemoryLimit);
  expect(() =>
    joinText(
      [child, child],
      { separator: "-", callee: "join" },
      context.clock.work,
    ),
  ).toThrow(ItemQueryMemoryLimit);
});

it("counts each occurrence of shared lists and UTF-16 text in a formula", () => {
  const child = ["😀"];
  const value = [child, child];
  expect(() => formulaValue(value, clock(3, 8).work)).toThrow(
    ItemQueryMemoryLimit,
  );
  expect(() => formulaValue(value, clock(4, 7).work)).toThrow(
    ItemQueryMemoryLimit,
  );
  expect(formulaValue(value, clock(4, 8).work)).toEqual(value);
});

it("checks folded text and joins without keeping the previous value", () => {
  const { work } = clock(3, 6);
  const join = () =>
    joinText([["a"], ["b"]], { separator: "-", callee: "join" }, work);
  expect(join()).toBe("a-b");
  expect(join()).toBe("a-b");
  expect(() => work.valueLimits.checkFold("ßß")).toThrow(ItemQueryMemoryLimit);
});
