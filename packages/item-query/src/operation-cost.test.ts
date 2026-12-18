import { expect, it } from "vitest";

import { dynamicRegExp, regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import { COST_SHAPES, prepareCost } from "./__fixtures__/cost-search.ts";
import { observed } from "./__fixtures__/observed-work.ts";
import scanSteps from "./__fixtures__/scan-steps.json" with { type: "json" };
import { parseDate, parseDuration } from "./filter-dates.ts";
import { errorValue, isError } from "./filter-error.ts";
import { invoke, METHOD_ENTRIES, methodOf } from "./filter-functions.ts";
import type { FilterValue } from "./filter-values.ts";
import { equals, isList } from "./filter-values.ts";
import { linearRegExp, regexpRule } from "./linear-regexp.ts";
import type { Membership } from "./list-membership.ts";
import { deadlineStop } from "./query-stop.ts";
import { textTooLong } from "./text-limit.ts";
import { NO_RESCAN_CHARGE } from "./work-budget.ts";

const clock = {
  now: Temporal.Instant.from("2024-07-15T12:00:00Z"),
  timeZone: "Europe/Berlin",
};

function pattern(native: RegExp): FilterValue {
  const regexp = linearRegExp(native.source, native.flags);
  if (!(regexp instanceof RegExp)) throw Error(regexpRule(regexp));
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
  mode: Membership | "unique",
  values: readonly FilterValue[],
) {
  const has = (value: FilterValue) =>
    list.some((element) => equals(element, value, context));
  switch (mode) {
    case "one":
      return isError(values[0]) ? values[0] : has(values[0]!);
    case "some":
      return values.some(has);
    case "every":
      return values.every(has);
    case "unique": {
      const kept: FilterValue[] = [];
      for (const value of list)
        if (!kept.some((other) => equals(other, value, context)))
          kept.push(value);
      return kept;
    }
  }
}

function record(identity: object | string): FilterValue {
  return { type: "record", identity, read: () => null };
}

const methods = METHOD_ENTRIES.filter(
  ([type, name, definition]) =>
    (type === "list" || type === "string") &&
    (definition.membership !== undefined ||
      definition.rest !== undefined ||
      name === "unique" ||
      name === "replace" ||
      name === "contains"),
);

for (const [, name, definition] of methods.filter(
  ([, key, entry]) => entry.membership !== undefined || key === "unique",
)) {
  const mode = definition.membership ?? "unique";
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
      ...["2024", "2024-04", "2023-12"].flatMap((month) =>
        ["2024-01", "2024-01-01", "2024-02"].map((day) => [
          parseDate(month, clock)!,
          [parseDate(day, clock)!],
        ]),
      ),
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
            mode === "unique"
              ? []
              : mode === "one"
                ? [candidates[0]!]
                : [candidates];
          expect(measure(list, name, args).result).toEqual(
            reference(list, mode, candidates),
          );
        }
      }
      values = values.map((value) => [value, [], "tail"]);
    }
  });
}
for (const [type, name, definition] of methods) {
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
      const all = definition.membership === "every" || name === "containsAll";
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
          : definition.membership === "one"
            ? [candidates[0]!]
            : [candidates],
      );
    }
    const variants =
      (type === "list" && name !== "named") || name === "replace";
    for (const nested of variants ? [false, true] : [false]) {
      const small = run(128, nested);
      const large = run(512, nested);
      expect(small.steps).toBeGreaterThan(0);
      expect(large.steps).toBeLessThan(6 * small.steps);
      expect(large.units).toBeLessThan(6 * small.units);
      expect(large.gap).toBeLessThan(8192);
    }
  });
}

for (const [, name] of methods.filter(
  ([type, , definition]) => type === "string" && definition.rest !== undefined,
)) {
  it(`string.${name} agrees with independent UTF-16 searches`, () => {
    const terms = [
      "",
      "ab",
      "ab",
      "b",
      "ba",
      "bab",
      "😀",
      "\ud83d",
      "\ude00",
      "é",
      "é",
    ];
    for (const text of [
      "",
      "abab",
      "bababa",
      "😀",
      "ab😀b",
      "éé",
      "abba",
      "abab😀éé",
    ]) {
      for (let i = 0; i <= terms.length; i++) {
        for (const args of [terms.slice(i), terms.slice(0, i)]) {
          const found = (term: string) => text.includes(term);
          expect(measure(text, name, args).result).toBe(
            name === "containsAll" ? args.every(found) : args.some(found),
          );
        }
      }
    }
  });
}

it("stops at a hit on a later needle and finds matches across windows", () => {
  const hit = measure("a".repeat(900_000), "containsAny", ["b", "a"]);
  expect(hit.result).toBe(true);
  expect(hit.steps).toBeLessThan(256);
  for (const edge of [128, 4224]) {
    const text = `${"a".repeat(edge - 1)}bc`;
    for (const name of ["containsAny", "containsAll"]) {
      expect(measure(text, name, ["abc"]).result).toBe(true);
      expect(measure(text, name, ["abc", "bc", "abc", ""]).result).toBe(true);
      expect(measure(text, name, ["ac"]).result).toBe(false);
    }
  }
});

it("keeps distinct nested date tuples in scan order", () => {
  const common = parseDate("2024", clock)!;
  const dates = Array.from({ length: 512 }, (_, i) => [
    common,
    [parseDate(String(2000 + i), clock)!],
  ]);

  const large = measure(dates, "unique", []);
  expect(large.result).toEqual(dates);
  expect(large.gap).toBeLessThan(8192);
});

it("polls through long lists, non-ASCII text and dense literal matches", () => {
  const text = "é".repeat(32_768);
  const list = Array.from({ length: 32_768 }, (_, i) => i);
  for (const run of [
    measure(list, "unique", []),
    measure(
      list.map(() => "x".repeat(32)),
      "unique",
      [],
    ),
    measure(
      list.map(() => "é".repeat(180)),
      "unique",
      [],
    ),
    measure(text, "replace", ["é", ""]),
    measure(text, "replace", ["é", "x"]),
  ]) {
    expect(run.gap).toBeLessThan(8192);
  }
});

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

it("checks repeated requests for words in separate names once", () => {
  const run = (size: number) =>
    measure(
      Array.from({ length: size }, (_, i) => (i % 2 === 0 ? "John" : "Doe")),
      "named",
      Array.from({ length: size }, () => "John Doe"),
    );
  const small = run(128);
  const large = run(512);
  expect(large.result).toBe(false);
  expect(large.steps).toBeLessThan(6 * small.steps);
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

it.each([false, true])(
  "checks common words once with distinct names %s",
  (distinct) => {
    const run = (size: number) => {
      const names = Array.from(
        { length: size },
        (_, i) =>
          (i % 2 === 0
            ? "a b c d e f g h i j k l m n o p"
            : "q r s t u v w x") + (distinct ? ` ${i}` : ""),
      );
      const requests = Array.from({ length: size }, (_, i) =>
        ["abcdefgh"[i % 8], "ijklmnop"[(i >> 3) % 8], "qrstuvwx"[i >> 6]].join(
          " ",
        ),
      );
      return measure(names, "named", requests);
    };
    const small = run(128);
    const large = run(512);
    expect(large.result).toBe(false);
    expect(large.steps).toBeLessThan(6 * small.steps);
  },
);

function combinations(words: string[], count: number): string[] {
  if (count === 0) return [""];
  return words.flatMap((word, index) =>
    combinations(words.slice(index + 1), count - 1).map((rest) =>
      `${word} ${rest}`.trim(),
    ),
  );
}

interface Operation {
  dateScan?: boolean;
  subject: string | readonly FilterValue[];
  name: string;
  args: readonly FilterValue[];
  expected: FilterValue;
}

function* operations(size: number): Generator<Operation> {
  const ids = Array.from({ length: size }, (_, i) => i);
  const instant = parseDate("2021-01-01T00:00:00Z", clock)!;
  const regexp = pattern(/abc/i);
  const datePairs = ids.map((i) => [
    parseDate(String(2000 + i), clock)!,
    instant,
  ]);
  for (const values of [
    ids,
    ids.map((i) => String(i % 4)),
    ids.map((i) => [[i % 2]]),
    ids.map((i) => record(String(i % 8))),
    ids.map(() => instant),
    ids.map(() => regexp),
    datePairs,
  ]) {
    yield {
      subject: values,
      dateScan: values === datePairs,
      name: "unique",
      args: [],
      expected: reference(values, "unique", []),
    };
    for (const position of [0, size >> 1, size - 1, size]) {
      const value = values[position] ?? "absent";
      yield {
        subject: values,
        dateScan: values === datePairs,
        name: "contains",
        args: [value],
        expected: reference(values, "one", [value]),
      };
      for (const count of [2, size]) {
        for (const [name, mode] of [
          ["containsAny", "some"],
          ["containsAll", "every"],
        ] as const) {
          const candidates = ids
            .slice(0, count)
            .map((i) => (i === count - 1 || mode === "every" ? value : -1));
          yield {
            subject: values,
            dateScan: values === datePairs,
            name,
            args: [candidates],
            expected: reference(values, mode, candidates),
          };
        }
      }
    }
  }
  const list = ids.map((i) => String(i));
  yield {
    subject: list,
    name: "containsAny",
    args: ["0", "missing"],
    expected: true,
  };
  yield {
    subject: list,
    name: "containsAll",
    args: ["0", "1"],
    expected: true,
  };
  yield { subject: list, name: "named", args: ["0", ...list], expected: true };
  const year = parseDate("2024", clock)!;
  const month = parseDate("2024-04", clock)!;
  const other = parseDate("2025", clock)!;
  const dates = ids.map((i) => (i % 2 !== 0 ? [month, other] : [other, month]));
  yield {
    subject: dates,
    dateScan: true,
    name: "containsAny",
    args: [ids.map(() => [year, year])],
    expected: false,
  };
  const names = ids.map((i) => `Ada Lovelace ${i}`);
  for (const count of [1, 5, size]) {
    for (const position of [0, size >> 1, size - 1, size]) {
      const args = ids
        .slice(0, count)
        .map((i) => `Ada ${i === count - 1 ? position : size + i}`);
      yield { subject: names, name: "named", args, expected: position < size };
      const text = "a".repeat(size * 16);
      for (const name of ["containsAny", "containsAll"]) {
        const all = name === "containsAll";
        const needles = ids
          .slice(0, count)
          .map((i) => (i === position ? "a" : all ? "aa" : "aaaaaaab"));
        const found = (needle: string) => text.includes(needle);
        yield {
          subject: text,
          name,
          args: needles,
          expected: all ? needles.every(found) : needles.some(found),
        };
      }
    }
  }
  for (const captures of [1, 12, 48]) {
    const native = dynamicRegExp(
      "Vary the number of active capture groups",
      "(.)".repeat(captures),
      "g",
    );
    const suffix = Array.from({ length: captures }, (_, i) => `$${i + 1}`).join(
      "",
    );
    for (const subject of [
      "",
      "a".repeat(captures),
      "a".repeat(captures * 4),
    ]) {
      for (const token of ["$a", "$$", "$1", "$&", "$01-$2"]) {
        const template = token.repeat(size) + suffix;
        yield {
          subject,
          name: "replace",
          args: [pattern(native), template],
          expected: subject.replace(native, template),
        };
      }
    }
  }
  const subject = "ab".repeat(size);
  for (const token of ["", "x", "$$", "ab"]) {
    yield {
      subject,
      name: "replace",
      args: ["a", token],
      expected: subject.replaceAll("a", () => token),
    };
  }
  const duration = parseDuration("P1D")!;
  const tree = ids.map((i) => ids.map((j) => i + j));
  for (const nested of [ids.map(() => duration), ids.map((i) => [i]), tree]) {
    const prefix = ids.slice(0, 8);
    yield {
      subject: [nested],
      name: "containsAny",
      args: [1, 2, 3],
      expected: false,
    };
    for (const values of [
      [...prefix, nested],
      [nested, ...prefix],
    ]) {
      yield { subject: values, name: "unique", args: [], expected: values };
    }
  }
  const shared = [duration, regexp, record("id")];
  for (const values of [
    ids.map((i) => [shared, i % 8]),
    ids.map((i) => parseDuration(`P${i + 1}D`)!),
  ]) {
    yield {
      subject: values,
      name: "unique",
      args: [],
      expected: reference(values, "unique", []),
    };
  }
  const precision = ["", "-01", "-01-01", "-01-01T00:00:00Z"];
  const vectors = ids.map((i) =>
    Array.from({ length: 5 }, (_, j) =>
      parseDate(
        String(1000 + (j === 0 ? i * 8 : j)) + precision[(i >> (2 * j)) & 3],
        clock,
      )!,
    ),
  );
  yield {
    subject: vectors,
    name: "unique",
    args: [],
    expected: vectors,
    dateScan: true,
  };
  if (size !== 256) return;
  const words = Array.from("abcdefghijklmnopqr");
  yield {
    subject: combinations(words.slice(1), 4).map((rest) => `a ${rest}`),
    name: "named",
    args: combinations(words, 6),
    expected: false,
  };
  for (const count of [8, 32, 64]) {
    const native = dynamicRegExp(
      "Vary zero-width captures",
      "()".repeat(count),
      "g",
    );
    const text = "a".repeat(64 * count);
    yield {
      subject: text,
      name: "replace",
      args: [pattern(native), ""],
      expected: text,
    };
  }
  for (const count of [8, 32]) {
    const native = dynamicRegExp(
      "Alternate optional captures",
      "(a)?".repeat(count),
      "g",
    );
    const text = `b${"a".repeat(count)}`.repeat(count === 8 ? 256 : 512);
    const template = `$1${ids
      .slice(0, count)
      .map((i) => `$${i + 1}`)
      .join("")
      .repeat(100)}`;
    const result = text.replace(native, template);
    yield {
      subject: text,
      name: "replace",
      args: [pattern(native), template],
      expected: result.length > 1_000_000 ? textTooLong("replace", 1) : result,
    };
  }
}

function inputSize(value: FilterValue): number {
  if (typeof value === "string") return 1 + value.length;
  if (isList(value))
    return value.reduce<number>(
      (total, element) => total + inputSize(element),
      1,
    );
  return 1;
}

// The scan costs are the observed steps of the same operations on fbb99f984.
// Every call must fit twice the scan plus 64. The 256 steps per input unit
// bound excludes date overlap scans, where equality is not transitive.
for (const size of [8, 64, 256] as const) {
  it(`bounds each operation by the scan and the input at size ${size}`, () => {
    let index = 0;
    for (const { subject, name, args, expected, dateScan } of operations(
      size,
    )) {
      const label = `${name} #${index}`;
      const oldSteps = scanSteps[size][index++]!;
      const run = measure(subject, name, args);
      expect(run.result, label).toEqual(expected);
      const scan = 2 * oldSteps + 64;
      const linear = 256 * (inputSize(subject) + inputSize(args));
      expect
        .soft(run.steps, label)
        .toBeLessThanOrEqual(dateScan ? scan : Math.min(scan, linear));
      expect.soft(run.gap, label).toBeLessThan(8192);
    }
    expect(index).toBe(scanSteps[size].length);
  });
}
it("finds a match after the shorter receiver ends", () => {
  expect(measure(["a"], "containsAny", [["x", "a"]]).result).toBe(true);
});

it("distinguishes an empty name part from no requested words after indexing", () => {
  const names = [...Array.from({ length: 12 }, () => "Ada"), "!"];
  expect(measure(names, "named", ["", "Li", "Bob"]).result).toBe(true);
});

it("emits repeated references with every capture active", () => {
  function run(n: number) {
    const subject = "a".repeat(n);
    const native = dynamicRegExp(
      "Vary the number of active capture groups",
      "(.)".repeat(n),
      "",
    );
    const template =
      "$1".repeat(3000 * n) +
      Array.from({ length: n }, (_, i) => `$${i + 1}`).join("");
    const result = measure(subject, "replace", [pattern(native), template]);
    expect(result.result).toBe(subject.replace(native, template));
    return result;
  }
  const small = run(12);
  const large = run(48);
  expect(large.steps).toBeLessThan(6 * small.steps);
  expect(large.gap).toBeLessThan(8192);
});

it.each(["x", "$1"])(
  "reuses absent capture runs when groups toggle with %s",
  (suffix) => {
    const run = (size: number) =>
      measure("ab".repeat(size), "replace", [
        pattern(regex("(a)|(b)|(c)|(d)", "g")),
        `${"$3$4".repeat(size)}${suffix}`,
      ]);
    const large = run(512);
    expect(large.result).toBe(
      suffix === "x" ? "x".repeat(1024) : "a".repeat(512),
    );
    expect(large.steps).toBeLessThan(6 * run(128).steps);
  },
);

it("indexes requests by their rare word even when each name has a different subset", () => {
  const run = (size: number) => {
    const ids = Array.from({ length: size }, (_, i) => i);
    const words = Array.from("abcdefghijklmnop");
    const common = words.join(" ");
    const subsets = combinations(words, 3);
    return measure(
      ids.map((i) => `${common} word${i}`),
      "named",
      ids.flatMap((i) => [`${subsets[i]} missing${i}`, `word${i} absent`]),
    );
  };
  const large = run(512);
  expect(large.result).toBe(false);
  expect(large.steps).toBeLessThan(6 * run(128).steps);
});

it("bounds steps per charged unit for growing templates, captures and requested words", () => {
  for (const shape of COST_SHAPES) {
    if (
      !shape.name.startsWith("template ") &&
      !shape.name.startsWith("name end")
    )
      continue;
    const stepsAt = (size: number) => {
      const run = prepareCost(shape, size);
      observed.reset();
      const units = run();
      const steps = observed.total();
      expect(steps, shape.name).toBeGreaterThan(0);
      expect(steps, shape.name).toBeLessThanOrEqual(8 * units);
      return steps;
    };
    expect(stepsAt(131_072), shape.name).toBeLessThan(6 * stepsAt(32_768));
  }
});

it("serializes a shared duration once when indexing distinct tuples", () => {
  const duration = parseDuration("P1D")!;
  const shared = [duration];
  const ids = Array.from({ length: 128 }, (_, i) => i);
  const values = [...ids, ...ids.map((i) => [i, shared, duration])];
  const run = measure(values, "unique", []);
  const serializations = observed.dates;
  expect(run.result).toEqual(values);
  expect(serializations).toBe(1);
});

it("keeps offsets and boundary context when a bounded pattern matches long text", () => {
  const input = "a😀b c\n".repeat(256);
  for (const native of [
    regex("(^a)|(b$)|(.)", "gmu"),
    regex("(\\b.)|(.{1,3})", "gu"),
    regex("(?<letter>a)|(😀)|(x)?", "gu"),
  ]) {
    const regexp = pattern(native);
    for (const template of ["", "$1", "$3$2$1", "$<letter>"]) {
      expect(measure(input, "replace", [regexp, template]).result).toBe(
        input.replace(native, template),
      );
    }
  }
});

it("counts only the referenced capture toward the output limit", () => {
  const input = "a".repeat(2048);
  const native = regex("(a+)(b)?", "g");
  const template = "$2".repeat(512);
  expect(measure(input, "replace", [pattern(native), template]).result).toBe(
    input.replace(native, template),
  );
});
