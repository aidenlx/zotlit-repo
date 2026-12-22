import { expect, it } from "vitest";

import { dynamicRegExp, regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import {
  COST_SHAPES,
  equivalentNameRequests,
  prepareCost,
  sizesFor,
} from "./__fixtures__/cost-search.ts";
import { observed } from "./__fixtures__/observed-work.ts";
import { parseDate, parseDuration } from "./filter-dates.ts";
import { errorValue, isError } from "./filter-error.ts";
import { invoke, METHOD_ENTRIES, methodOf } from "./filter-functions.ts";
import type { FilterValue } from "./filter-values.ts";
import { equals, isList, typeOf } from "./filter-values.ts";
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
    function run(size: number, alternate: boolean) {
      const indexes = Array.from({ length: size }, (_, i) => i);
      if (name === "replace") {
        const template = (alternate ? "$<skip>" : "$1").repeat(size);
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
      const wrap = (i: number) => (alternate ? record(String(i)) : i);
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
    for (const alternate of variants ? [false, true] : [false]) {
      const small = run(128, alternate);
      const large = run(512, alternate);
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

it("follows a suffix when a longer text prefix stops matching", () => {
  const needles = Array.from({ length: 1024 }, (_, i) => `z${i}`);
  const text = `${"a".repeat(4097)}b`;
  expect(measure(text, "containsAny", [...needles, "aab"]).result).toBe(true);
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
  repeats?: number;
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
    ids.map((i) => i % 2 === 0),
    ids.map((i) => (i % 2 === 0 ? Number.NaN : -0)),
    ids.map((i) => [[i % 2]]),
    ids.map((i) => record(String(i % 8))),
    ids.map(() => instant),
    ids.map(() => regexp),
    datePairs,
  ]) {
    yield {
      subject: values,
      name: "unique",
      args: [],
      expected: reference(values, "unique", []),
    };
    for (const position of [0, size >> 1, size - 1, size]) {
      const value = values[position] ?? "absent";
      yield {
        subject: values,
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

function* boundaries(): Generator<Operation> {
  const key = "ABCD2345";
  const duration = parseDuration("1d")!;
  const prefix = [0, 1, 2, 3, 4, 5, 6, 7];
  function replace(
    subject: string,
    native: RegExp,
    template: string,
  ): Operation {
    const output = subject.replace(native, template);
    return {
      subject,
      name: "replace",
      args: [pattern(native), template],
      expected: output.length > 1_000_000 ? textTooLong("replace", 1) : output,
    };
  }
  function search(subject: string, name: string, args: string[]): Operation {
    const hit = (needle: string) => subject.includes(needle);
    return {
      subject,
      name,
      args,
      expected: name === "containsAny" ? args.some(hit) : args.every(hit),
    };
  }
  for (const size of [420, 440, 460, 480, 500, 520, 540, 550]) {
    const tuple = [
      1,
      Array.from({ length: size * key.length }, () => duration),
    ];
    yield {
      subject: [tuple],
      name: "containsAny",
      args: [1, 2, [2, 0]],
      expected: false,
    };
    const values = [...prefix, tuple, [2, 0]];
    yield { subject: values, name: "unique", args: [], expected: values };
  }
  for (const count of [16, 20, 24, 28, 32, 42, 48]) {
    yield replace("aaa", regex("(a)", "g"), "$1$&".repeat(10_000 * count));
    yield replace("a", regex("(a)", "g"), "$1$&".repeat(5000 * count));
  }
  const probes = (count: number, last: string) => [
    ...Array.from({ length: count }, () => "z"),
    last,
  ];
  for (const size of [30, 40, 50, 60, 70, 80, 90])
    yield search("a".repeat(10_000 * size), "containsAny", probes(70, "aab"));
  const empty = dynamicRegExp("64 empty captures", "()".repeat(64), "g");
  yield replace("a".repeat(2048), empty, "$64");
  yield replace("a".repeat(1000), regex("(a)|(b)", "g"), "$2$1".repeat(1000));
  const requests = Array.from(
    { length: 64 },
    (_, i) => `${i} b c d e f g h i j k l m n o p q r s t u v w`,
  );
  for (const repeats of [1, 11, 12, 13])
    yield {
      subject: ["a", "a", "a"],
      name: "named",
      args: requests,
      expected: false,
      repeats,
    };
  yield search(`${"a".repeat(600_000)}z`, "containsAll", probes(65, "aaz"));
  yield search("a".repeat(600_000), "containsAny", probes(65, "aab"));

  yield search(`${"a".repeat(4097)}b`, "containsAny", probes(70, "aab"));
  yield replace("a".repeat(2500), regex("(a)", "g"), "$1".repeat(300));
  yield replace(
    "a".repeat(4096),
    empty,
    Array.from({ length: 64 }, (_, i) => `$${i + 1}`).join(""),
  );
  yield replace("a".repeat(16), regex("(a)", "g"), "$1$&".repeat(31_251));
  for (const count of [25, 32, 38]) {
    yield {
      subject: "a".repeat(count * 10_000).split(""),
      name: "unique",
      args: [],
      expected: ["a"],
    };
  }
  for (const count of [33, 35, 38, 40]) {
    const subject = "a".repeat(count * 10_000).split("");
    yield { subject, name: "contains", args: ["!"], expected: false };
    yield { subject, name: "containsAll", args: ["!", "?"], expected: false };
  }
  for (const count of [41, 45, 48])
    yield {
      subject: key.repeat(count * 10_000).split(""),
      name: "containsAll",
      args: ["!", "?"],
      expected: false,
    };
  for (const count of [8, 12, 16, 20, 24])
    yield search(
      "a".repeat(10_000 * count),
      "containsAny",
      Array.from("bcdefghijklm", (c) => `a${c}`),
    );
  const needles = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      String.fromCharCode(512 + i).repeat(256),
    );
  for (const count of [128, 192, 256, 320])
    yield search("a".repeat(30_000), "containsAny", needles(count));
  for (const repeats of [40, 60, 80, 100])
    yield {
      ...search(`${"a".repeat(128)}z`, "containsAny", ["z", ...needles(64)]),
      repeats,
    };
  for (const count of [32, 42, 48, 49]) {
    const native = dynamicRegExp(
      "optional captures",
      `a${"(b)?".repeat(count)}`,
      "g",
    );
    const template = Array.from({ length: count }, (_, i) => `$${i + 1}`).join(
      "",
    );
    yield replace("a".repeat(4096), native, template);
    yield replace("za".repeat(4096), native, template);
  }
  const tail = Array.from({ length: 5000 }, (_, i) =>
    parseDuration(`P${i + 1}D`)!,
  );
  yield {
    subject: [[1, tail]],
    name: "containsAny",
    args: [1, 2, [2, 0]],
    expected: false,
  };
  const alphabet = Array.from("abcdefghijklm");
  const permutations = Array.from({ length: 2048 }, (_, rank) => {
    let n = rank;
    const words = [...alphabet];
    return alphabet
      .map(() => {
        const at = n % words.length;
        n = Math.floor(n / words.length);
        return words.splice(at, 1)[0];
      })
      .join(" ");
  });
  yield {
    subject: permutations,
    name: "named",
    args: combinations(alphabet, 6).map((words) => `${words} z`),
    expected: false,
  };

  const chars = key.repeat(40_000).split("");
  yield {
    subject: key.repeat(50_000).split(""),
    name: "containsAny",
    args: ["A", "B"],
    expected: true,
  };
  yield {
    subject: Array.from({ length: 50_000 }, () => ["a"]),
    name: "unique",
    args: [],
    expected: [["a"]],
  };
  yield { subject: chars, name: "named", args: ["A"], expected: true };
  yield replace(key, /!/g, "$a".repeat(320_000));
  const text = "a".repeat(900_000);
  yield search(text, "containsAny", ["a", "b", "c", "d", "e"]);
  const instant = parseDate("2021-01-01T00:00:00Z", clock)!;
  const long = pattern(
    dynamicRegExp("long repeated regexp", "a".repeat(128), ""),
  );
  for (const [value, length] of [
    [instant, 5200],
    [long, 40_000],
  ] as const)
    yield {
      subject: Array.from({ length }, () => value),
      name: "unique",
      args: [],
      expected: [value],
    };
  yield {
    subject: chars,
    name: "containsAll",
    args: ["!", "?"],
    expected: false,
  };
  for (const name of ["containsAny", "containsAll"])
    yield search(text, name, ["aaaaaaab", "b", "c", "d", "e"]);
  for (const token of ["$a", "$$", "$&"])
    yield replace(key, /./, token.repeat(token === "$a" ? 320_000 : 440_000));
  for (const count of [166, 165])
    yield {
      subject: [key],
      name: "named",
      args: [key, ...Array.from({ length: count }, () => key.repeat(32))],
      expected: true,
    };
  yield {
    subject: Array.from({ length: 40_000 }, () => [["a"]]),
    name: "unique",
    args: [],
    expected: [[["a"]]],
  };
  for (const late of [
    chars.slice(0, 160_000),
    chars.slice(0, 80_000).map((c) => [c]),
  ])
    yield {
      subject: key.split(""),
      name: "containsAny",
      args: ["B", late],
      expected: true,
    };
  yield {
    subject: chars,
    name: "containsAll",
    args: ["!", "A"],
    expected: false,
  };
  yield search(text, "containsAny", ["ab", "b", "c", "d", "e"]);
  yield search(text, "containsAll", ["a", "a", "a", "a", "a"]);
  for (const n of [8, 32, 48])
    yield replace(
      key.repeat(6),
      dynamicRegExp("many captures", "(.)".repeat(n), ""),
      "$1".repeat(160_000) +
        Array.from({ length: n }, (_, i) => `$${i + 1}`).join(""),
    );
  const ids = Array.from({ length: 5200 }, (_, i) => i);
  const nested = Array.from({ length: 56_000 }, (_, i) => [i]);
  for (const value of [ids.map(() => duration), ids, nested])
    yield {
      subject: [value],
      name: "containsAny",
      args: [1, 2, 3],
      expected: false,
    };
  yield replace(key, /./, "$a".repeat(480_000));
  yield {
    subject: Array.from({ length: 5576 }, () => instant),
    name: "unique",
    args: [],
    expected: [instant],
  };
  yield {
    subject: [...prefix, nested],
    name: "unique",
    args: [],
    expected: [...prefix, nested],
  };
  yield replace(
    "ab".repeat(1000),
    regex("a|(b)|(c)|(d)", "g"),
    "$2$3".repeat(500),
  );
  yield replace(
    "a".repeat(1000),
    dynamicRegExp("empty captures before a", `${"()".repeat(54)}a`, "g"),
    "$1",
  );
  yield replace("a".repeat(1000), regex("(a)", "g"), "$1$&".repeat(500));
  for (const n of [64, 128]) {
    const dates = (year: string) =>
      Array.from({ length: n }, (_, i) => [
        parseDate(`${year}-01-01`, clock)!,
        ...Array.from({ length: Math.log2(n) }, (_, j) =>
          parseDate((i & (1 << j)) !== 0 ? "2021-01" : "2021-01-01", clock)!,
        ),
      ]);
    yield {
      subject: dates("2021"),
      name: "containsAny",
      args: [dates("2022")],
      expected: false,
    };
  }
  for (const n of [64, 128, 512, 2048]) {
    const durations = Array.from({ length: n }, () => parseDuration("P1D")!);
    yield { subject: durations, name: "contains", args: [1], expected: false };
    for (const count of [1, 2, 3, 4, 5])
      yield {
        subject: durations,
        name: "containsAny",
        args: Array.from({ length: count }, (_, i) => i + 1),
        expected: false,
      };
  }
  for (const n of [1000, 4000, 16000]) {
    yield search(
      "a".repeat(n),
      "containsAny",
      Array.from({ length: 8 }, (_, i) => "b".repeat(i + 1)),
    );
    yield search(
      "a".repeat(n),
      "containsAll",
      Array.from({ length: 8 }, (_, i) => `${"a".repeat(i + 1)}b`),
    );
  }
  for (const [subject, args] of [
    ["a", ["b", "c", "d"]],
    ["abc", ["ab", "bc", "c"]],
    ["a".repeat(128), Array.from("bcdefghi")],
    ["a".repeat(5000), ["b".repeat(256)]],
  ] as const) {
    for (const name of ["containsAny", "containsAll"])
      yield search(subject, name, [...args]);
  }
  for (const count of [64, 256, 512, 1400])
    yield replace(
      "a".repeat(count),
      regex("(a)|(b)", "g"),
      "$2$1".repeat(Math.floor(1_000_000 / count)),
    );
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

function homogeneous(
  values: readonly FilterValue[],
  probes: readonly FilterValue[],
) {
  const kind = typeOf(values[0] ?? null);
  return (
    ["string", "number", "boolean", "record"].includes(kind) &&
    values.every((value) => typeOf(value) === kind) &&
    probes.every((value) => typeOf(value) === kind)
  );
}

for (const size of [8, 64, 256, "boundaries"] as const) {
  it(`checks results, metering and linear indexed work at size ${size}`, () => {
    let index = 0;
    const cases = size === "boundaries" ? boundaries() : operations(size);
    for (const { subject, name, args, expected, repeats = 1 } of cases) {
      const current = index++;
      for (let repeat = 0; repeat < repeats; repeat++) {
        const label = `${name} #${current}`;

        const run = measure(subject, name, args);
        expect(run.result, label).toEqual(expected);

        const output =
          name === "replace" && typeof expected === "string"
            ? expected.length
            : 0;
        const maxStepsPerUnit = name === "replace" ? 1024 : 256;
        const linear =
          maxStepsPerUnit * (inputSize(subject) + inputSize(args) + output);
        const candidates =
          args.length === 1 && name !== "contains" && isList(args[0]!)
            ? args[0]
            : args;
        const indexed =
          typeof subject === "string" ||
          name === "named" ||
          homogeneous(subject, candidates);
        const charged = 8 * run.units;
        expect
          .soft(run.steps, label)
          .toBeLessThanOrEqual(indexed ? Math.min(linear, charged) : charged);
        expect.soft(run.gap, label).toBeLessThan(8192);
      }
    }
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

it("reads sparse capture numbers without changing subsequent matches", () => {
  const native = dynamicRegExp(
    "Only the last and first captures are referenced",
    `(a)${"(b)".repeat(62)}(?<last>c)`,
    "g",
  );
  const input = `a${"b".repeat(62)}c`.repeat(32);
  const regexp = pattern(native);
  for (const template of ["$64$1", "$<last>", "$2", "$64$1"]) {
    expect(measure(input, "replace", [regexp, template]).result).toBe(
      input.replace(native, template),
    );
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

it("charges for each string key and each equal-length structured comparison", () => {
  for (const length of [256, 4096]) {
    const keys = Array.from(
      { length: 64 },
      (_, i) => "x".repeat(length) + String(i).padStart(2, "0"),
    );
    for (const values of [keys, keys.map(record)]) {
      expect(measure(values, "unique", []).units).toBeGreaterThanOrEqual(
        (length * values.length) / 4,
      );
      const nested = values.map((v) => [v]);
      expect(measure(nested, "unique", []).units).toBeGreaterThanOrEqual(
        (length * values.length * (values.length - 1)) / 2 / 16,
      );
    }
  }
});

it("rejects the 54-group probe before it can start matching", () => {
  const pattern = linearRegExp(`a${"(b)?".repeat(54)}`, "g");
  if (pattern instanceof RegExp) throw Error("Expected the program limit");
  expect(regexpRule(pattern)).toContain("200");
});

it("scales with the input when optional captures start after a gap", () => {
  const native = dynamicRegExp(
    "maximum optional groups",
    `a${"(c)?".repeat(49)}`,
    "g",
  );
  const template = Array.from({ length: 49 }, (_, i) => `$${i + 1}`).join("");
  function run(count: number) {
    const subject = "za".repeat(count);
    const result = measure(subject, "replace", [pattern(native), template]);
    expect(result.result).toBe(subject.replace(native, template));
    return result;
  }
  const small = run(1024);
  const large = run(4096);
  expect(large.steps).toBeLessThan(6 * small.steps);
  expect(large.units).toBeLessThan(6 * small.units);
});

it("intersects requested words within a name across blocks of 32 names", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const names = Array.from({ length: 8192 }, (_, i) =>
    Array.from({ length: 13 }, (_, j) => letters[2 * j + ((i >> j) & 1)]).join(
      " ",
    ),
  );
  const requests: string[] = [];
  for (let mask = 0; requests.length < names.length; mask++) {
    const pairs = Array.from({ length: 13 }, (_, i) => i).filter(
      (i) => (mask & (1 << i)) !== 0,
    );
    if (pairs.length !== 4) continue;
    for (let i = 0; i < 16; i++) {
      const terms = pairs.map((pair, j) => 2 * pair + ((i >> j) & 1));
      terms.push(terms[3]! ^ 1);
      requests.push(terms.map((term) => letters[term]).join(" "));
    }
  }
  const run = measure(names, "named", requests);
  expect(run.result).toBe(false);
  expect(run.steps).toBeLessThan(
    256 * (inputSize(names) + inputSize(requests)),
  );
  expect(run.gap).toBeLessThan(8192);
  expect(measure(names, "named", [...requests, names.at(-1)!]).result).toBe(
    true,
  );
});

it("avoids repeated intersections for equivalent word sets", () => {
  const run = (size: number) => {
    const { names, requests } = equivalentNameRequests(size);
    const measured = measure(names, "named", requests);
    expect(measured.result).toBe(false);
    expect(measured.gap).toBeLessThan(8192);
    return measured.steps;
  };
  expect(run(8192)).toBeLessThan(6 * run(2048));
});

it("polls during long key hashing and resolves duplicates by value", () => {
  const keys = Array.from({ length: 64 }, (_, i) =>
    ["x".repeat(16_379), String(10_000 + i)].join(""),
  );
  const duplicate = ["x".repeat(16_379), "10001"].join("");
  for (const wrap of [(s: string) => s, record]) {
    const list = keys.map(wrap);
    const probes = [wrap(duplicate), wrap(keys[0]!)];
    const result = measure([...list, ...probes], "unique", []);
    expect(result.result).toEqual(list);
    expect(result.gap).toBeLessThan(8192);
    expect(result.steps).toBeLessThanOrEqual(8 * result.units);
    expect(result.units).toBeGreaterThanOrEqual((keys.length * 16_384) / 2);
    for (const name of ["containsAny", "containsAll"])
      expect(measure(list, name, [probes]).result).toBe(true);
  }
});

it("bounds cold and alternating capture work even for expanded Unicode properties", () => {
  for (const native of [
    regex("(a)(b{0,90})", "g"),
    dynamicRegExp(
      "Expanded Unicode properties",
      `(a)(${"\\p{L}?".repeat(47)})`,
      "gu",
    ),
  ]) {
    const regexp = pattern(native);
    for (const template of ["$1", "$2", "$1", "$2"]) {
      const run = measure("a", "replace", [regexp, template]);
      expect(run.result).toBe("a".replace(native, template));
      expect(run.gap).toBeLessThan(8192);
      expect(run.steps).toBeLessThan(8 * run.units);
    }
  }
});

it("separates long keys that collide under FNV-1a", () => {
  const prefix = "x".repeat(16_378);
  const key = `${prefix}009pf8`;
  const fnv1aCollision = `${prefix}00arj6`;
  expect(measure([key, fnv1aCollision, key], "unique", []).result).toEqual([
    key,
    fnv1aCollision,
  ]);
  const collision = measure([key], "containsAny", [fnv1aCollision]);
  const miss = measure([key], "containsAny", [`${prefix}000000`]);
  expect(collision.result).toBe(false);
  expect(collision.units).toBe(miss.units);
  const hit = measure([key], "containsAny", [key]);
  expect(hit.units - miss.units).toBeGreaterThanOrEqual(key.length / 16);
  expect(measure([key], "containsAll", [[key, fnv1aCollision]]).result).toBe(
    false,
  );
  expect(
    measure([fnv1aCollision, key], "containsAll", [[key, fnv1aCollision]])
      .result,
  ).toBe(true);
});

it.each([16, 40])(
  "indexes reordered subject words only once with %i requested words",
  (count) => {
    const words = Array.from({ length: count }, (_, i) => `w${i}`);
    const subset = words.slice(0, 12);
    function run(size: number) {
      const ids = Array.from({ length: size }, (_, i) => i);
      const names = ids.map((i) => {
        const parts = [...words];
        for (let j = 1; j < subset.length; j++)
          if ((i & (1 << j)) !== 0)
            [parts[0], parts[j]] = [parts[j]!, parts[0]!];
        return [...parts, i % 2 === 1 ? "y" : "z"].join(" ");
      });
      const requests = ids.map((i) =>
        [...subset.filter((_, j) => (i & (1 << j)) !== 0), "y", "z"].join(" "),
      );
      requests.push([...words, "y", "z"].join(" "));
      const result = measure(names, "named", requests);
      expect(result.result).toBe(false);
      expect(result.gap).toBeLessThan(8192);
      return result.steps;
    }
    expect(run(4096)).toBeLessThan(6 * run(1024));
  },
);

it.each(["$1", "$&"])(
  "batches repeated %s references between literals",
  (token) => {
    const native = regex("(a)(b)?()()()()()()()(c)?", "g");
    const input = "aa";
    const template = `[${token.repeat(16384)}0]${token.repeat(129)}`;
    const run = measure(input, "replace", [pattern(native), template]);
    const expected = input.replace(native, template);
    expect(run.result).toBe(expected);
    expect(run.steps).toBeLessThan(template.length + expected.length);
    expect(run.gap).toBeLessThan(8192);
  },
);

it("bounds steps per charged unit for each query primitive at each size", () => {
  for (const shape of COST_SHAPES) {
    const { name } = shape;
    if (
      !name.endsWith(" | text | a") &&
      !name.startsWith("primitive ") &&
      !name.startsWith("indexed ") &&
      !name.startsWith("template ") &&
      !name.startsWith("name end")
    )
      continue;
    const ratios = sizesFor(shape, true).map((size) => {
      const run = prepareCost(shape, size);
      observed.reset();
      const units = run();
      const steps = observed.total();
      expect(units, name).toBeGreaterThan(0);
      expect(steps, `${name} at ${size}`).toBeLessThanOrEqual(8 * units);
      return steps / units;
    });
    expect(ratios.at(-1)!, name).toBeLessThanOrEqual(2 * ratios[0]!);
  }
});
