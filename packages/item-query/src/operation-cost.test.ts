import { expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import { observed } from "./__fixtures__/observed-work.ts";
import { parseDate, parseDuration } from "./filter-dates.ts";
import { errorValue } from "./filter-error.ts";
import { invoke, METHOD_ENTRIES, methodOf } from "./filter-functions.ts";
import type { FilterValue } from "./filter-values.ts";
import { equals } from "./filter-values.ts";
import { linearRegExp } from "./linear-regexp.ts";
import { deadlineStop } from "./query-stop.ts";
import { NO_RESCAN_CHARGE } from "./work-budget.ts";

const clock = {
  now: Temporal.Instant.from("2024-07-15T12:00:00Z"),
  timeZone: "Europe/Berlin",
};

function pattern(native: RegExp): FilterValue {
  const regexp = linearRegExp(native.source, native.flags);
  if (!(regexp instanceof RegExp)) throw Error(regexp.unsupported);
  return { type: "regexp", regexp };
}

function measure(
  subject: string | readonly FilterValue[],
  name: string,
  args: readonly FilterValue[],
) {
  const method = methodOf(
    typeof subject === "string" ? "string" : "list",
    name,
  )!;
  let last = 0;
  let gap = 0;
  let units = 0;
  observed.reset();
  const poll = () => {
    const steps = observed.total();
    gap = Math.max(gap, steps - last);
    last = steps;
    return 0;
  };
  const stop = deadlineStop(1, poll);
  const result = invoke(
    method,
    { subject, name, args },
    {
      ...clock,
      work: {
        charge(cost) {
          units += cost;
          stop.charge(cost);
        },
      },
    },
  );
  poll();
  return { result, steps: last, gap, units };
}

const context = { clock, chargeRescan: NO_RESCAN_CHARGE };
function reference(
  list: readonly FilterValue[],
  name: string,
  values: readonly FilterValue[],
) {
  const has = (value: FilterValue) =>
    list.some((element) => equals(element, value, context));
  switch (name) {
    case "contains":
      return has(values[0]!);
    case "containsAny":
      return values.some(has);
    case "containsAll":
      return values.every(has);
    case "unique": {
      const kept: FilterValue[] = [];
      for (const value of list)
        if (!kept.some((other) => equals(other, value, context)))
          kept.push(value);
      return kept;
    }
    default:
      throw Error(name);
  }
}

function record(identity: object | string): FilterValue {
  return { type: "record", identity, read: () => null };
}

const methods = METHOD_ENTRIES.filter(
  ([type, name, definition]) =>
    (type === "list" || type === "string") &&
    (definition.rest !== undefined ||
      name === "unique" ||
      name === "replace" ||
      name === "contains"),
);

for (const [, name] of methods.filter(
  ([type, name]) => type === "list" && name !== "named",
)) {
  it(`list.${name} agrees with a scan in each order and at each depth`, () => {
    const id = {};
    const source = [
      null,
      false,
      true,
      0,
      -0,
      1,
      "1",
      "😀",
      "é",
      "é",
      "id",
      record(id),
      record(id),
      record({}),
      record("id"),
      record("id"),
      ...[
        "2024-01",
        "2024",
        "2024-03-01",
        "2024-02-29T23:30:00Z",
        "2024-03-01T01:00:00Z",
      ].map((s) => parseDate(s, clock)!),
      parseDuration("1d")!,
      parseDuration("P1D")!,
      pattern(/a/),
      pattern(/a/i),
      pattern(/a/),
      errorValue({ code: "not-finite", operation: "*" }),
    ];
    let values: FilterValue[] = source;
    for (let depth = 0; depth < 4; depth++) {
      for (const order of [values, values.toReversed()]) {
        for (let i = 0; i < order.length; i++) {
          const list = order.slice(0, i);
          const candidates = order.slice(i, i + 3);
          const args =
            name === "unique"
              ? []
              : name === "contains"
                ? [candidates[0]!]
                : [candidates];
          if (
            name === "contains" &&
            depth === 0 &&
            candidates[0] === source.at(-1)
          )
            continue;
          expect(measure(list, name, args).result).toEqual(
            reference(list, name, candidates),
          );
        }
      }
      values = values.map((value) => [value, [], "tail"]);
    }
  });
}
for (const [type, name] of methods) {
  it(`${type}.${name} scales with both inputs and polls a frozen clock`, () => {
    function run(size: number, nested: boolean) {
      const indexes = Array.from({ length: size }, (_, i) => i);
      if (name === "replace") {
        const template = (nested ? "$<skip>" : "$1").repeat(size);
        return measure("a".repeat(size), name, [
          pattern(regex("(?<skip>b)?a", "g")),
          template,
        ]);
      }
      if (name === "named")
        return measure(
          indexes.map((i) => `Ada ${i}`),
          name,
          indexes.map((i) => `Ada z${i}`),
        );
      const all = name === "containsAll";
      if (type === "string") {
        const text = "a".repeat(size * 8);
        const needles = indexes.map((i) =>
          all ? "a".repeat(1 + (i % 16)) : `x${i}`,
        );
        return measure(text, name, name === "contains" ? ["x"] : needles);
      }
      const wrap = (i: number) => (nested ? [[i]] : i);
      const list = indexes.map(wrap);
      const candidates = indexes.map((i) => wrap(all ? size - 1 : size + i));
      return measure(
        list,
        name,
        name === "unique"
          ? []
          : name === "contains"
            ? [candidates[0]!]
            : [candidates],
      );
    }
    for (const nested of [false, true]) {
      const small = run(128, nested);
      const large = run(512, nested);
      expect(small.steps).toBeGreaterThan(0);
      expect(large.steps).toBeLessThan(6 * small.steps);
      expect(large.units).toBeLessThan(6 * small.units);
      expect(large.gap).toBeLessThan(8192);
    }
  });
}

it("matches native replacement across match densities and capture widths", () => {
  for (const native of [
    regex("(a)?b", "g"),
    regex("(?<x>a+)(b)?", "g"),
    regex("()", "gu"),
    /a/,
    /z/g,
  ]) {
    const regexp = pattern(native);
    for (const text of ["", "😀ab", "aaaa", "bbbb", "aba", "a".repeat(128)]) {
      for (const token of [
        "$",
        "$$",
        "$&",
        "$01",
        "$10",
        "$<",
        "$<x>",
        "$<none>",
        "$'",
        "$`",
      ]) {
        const replacement = `${token.repeat(3)}$1`;
        expect(measure(text, "replace", [regexp, replacement]).result).toBe(
          text.replace(native, replacement),
        );
        expect(measure(text, "replace", [token, replacement]).result).toBe(
          text.replaceAll(token, () => replacement),
        );
      }
    }
  }
});

it("finds the words of one name and the joined forms in either order", () => {
  const parts = /[^\p{L}\p{M}\p{N}]+/u;
  const names = ["", "!", "王 明", "Ada Ada", "Éva-Li", "王-明", "Ada", "Li"];
  const queries = [
    "",
    "!",
    "王明",
    "明王",
    "Ada Li",
    "eva li",
    "Ada Ada",
    "LI",
  ];
  for (const first of names)
    for (const second of names)
      for (const query of queries) {
        const list = [first, second];
        const wanted = searchFold(query);
        const words = wanted.split(parts).filter(Boolean);
        const expected = list.some((name) => {
          const folded = searchFold(name);
          const spaced = folded.split(" ");
          return (
            (words.length > 0 ? words : [wanted]).every((word) =>
              folded.split(parts).includes(word),
            ) ||
            (["明王", "王明"].includes(wanted) &&
              [spaced.join(""), spaced.reverse().join("")].includes(wanted))
          );
        });
        expect(measure(list, "named", ["absent", query]).result).toBe(expected);
      }
});
