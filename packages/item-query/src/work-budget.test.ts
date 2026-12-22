import { Cause, Effect, Exit, Predicate } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryStopped } from "@zotlit/db/item-query";
import { BINARY_OPERATORS, UNARY_OPERATORS } from "@zotlit/filter-expression";

import type { RateTable } from "./__fixtures__/rate-sweep.ts";
import {
  caseCounts,
  caseId,
  chargedUnits,
  classItems,
  COUNT_CLASSES,
  COUNT_SIZE,
  countText,
  isAsciiClass,
  RATE_TARGET,
  readLength,
  sweepCases,
  SWEPT_MEMBERS,
} from "./__fixtures__/rate-sweep.ts";
import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect, TEST_NOW } from "./__fixtures__/test-helpers.ts";
import measured from "./__fixtures__/text-measurements.json" with { type: "json" };
import { WORK_CASES, workItem } from "./__fixtures__/work-cases.ts";
import { evaluate } from "./filter-evaluate.ts";
import {
  GLOBAL_FUNCTION_NAMES,
  invoke,
  methodOf,
  METHOD_ENTRIES,
  PROPERTY_ENTRIES,
} from "./filter-functions.ts";
import { planFilter } from "./filter-plan.ts";
import type { QueryStop } from "./index.ts";
import {
  collectQuery,
  ItemQueryStop,
  ItemQueryTimeLimit,
  ITEMS,
} from "./index.ts";
import { linearRegExp, regexpRule } from "./linear-regexp.ts";
import type { QueryClock } from "./query-clock.ts";
import { meteredSearches } from "./regexp-runtime.ts";
import {
  TEXT_RATES,
  WORK_UNITS,
  WORK_UNIT_NS,
  workForValueOccurrence,
} from "./work-budget.ts";

const LIMIT = 5_000;

const counting = (limit: number) => (): QueryStop => {
  let left = limit;
  return {
    limitMs: 1_000,
    charge: (units) => {
      left -= units;
      if (left < 0) throw ItemQueryStopped.make({});
    },
    afterStatement: Effect.void,
  };
};

async function query(
  filter: string,
  workLimit: number | undefined,
  { limit = 1, ...options }: RunOptions & { limit?: number | null } = {},
) {
  using scenario = openScenarioDatabase(connectClient);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["key"],
      sort: [{ field: "key", direction: "asc" }],
      filter,
      limit,
    }).pipe(
      Effect.provideService(
        ItemQueryStop,
        workLimit === undefined ? undefined : counting(workLimit),
      ),
    ),
    { client: scenario.db, ...options },
  );
  return exit;
}

function failure(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) throw new Error("The query did not fail.");
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw new Error(String(exit.cause));
  return error.value;
}

const HEAVY: readonly [kind: string, filter: string][] = [
  ["steps of map", 'title.repeat(50).split("").map(value + "x").length < 0'],
  [
    "steps of reduce",
    'title.repeat(50).split("").reduce(acc + value, "").length < 0',
  ],
  ["comparisons of sort", 'title.repeat(200).split("").sort().length < 0'],
  [
    "comparisons of unique",
    'title.repeat(50).split("").map(index).unique().length < 0',
  ],
  ["texts that repeat makes", 'title.repeat(2000).lower().contains("zzzz")'],
  ["characters of matches", "/zz+q/.matches(title.repeat(2000))"],
  [
    "characters of replace",
    'title.repeat(2000).replace(/(\\w+)\\s/g, "$1").length < 0',
  ],
  ["characters of split", "title.repeat(2000).split(/\\s+/).length < 0"],
];

describe("a query that does more work than its limit", () => {
  it.each(HEAVY)(
    "stops at the limit of %s, and runs to its end with no limit",
    async (_kind, filter) => {
      const stopped = failure(await query(filter, LIMIT));
      expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
      expect(stopped).toMatchObject({ limitMs: 1_000 });
      const ended = await query(filter, undefined);
      expect(Exit.isSuccess(ended), String(ended)).toBe(true);
    },
  );

  it("stops at the limit while it sorts every match on disk", async () => {
    const filter = 'title.repeat(50).split("").map(value + "x").length >= 0';
    const stopped = failure(
      await query(filter, LIMIT, { limit: null, budgetBytes: 32_768 }),
    );
    expect(stopped).toBeInstanceOf(ItemQueryTimeLimit);
  });
});

it("gives an ordinary query the same rows under the limit", async () => {
  const filter =
    '/^the /i.matches(title) || title.replace(/\\s+/g, " ").contains("a") || tags.contains("to-read")';
  const limited = await query(filter, 10_000_000, { limit: null });
  const unlimited = await query(filter, undefined, { limit: null });
  expect(Exit.isSuccess(limited)).toBe(true);
  expect(limited).toEqual(unlimited);
});

const QUERY_CLOCK = {
  now: Temporal.Instant.from(TEST_NOW),
  timeZone: "Europe/Berlin",
} as const;

function planned(filter: string) {
  const plan = planFilter(filter);
  if ("kind" in plan) throw new Error(`${filter}: ${plan.kind}`);
  return plan;
}

function charges(
  filter: string,
  item: ReturnType<typeof workItem>,
  limit: number,
): { readonly stopped: boolean; readonly charges: readonly number[] } {
  const plan = planned(filter);
  const charged: number[] = [];
  let left = limit;
  const clock: QueryClock = {
    ...QUERY_CLOCK,
    work: {
      charge: (units) => {
        charged.push(units);
        left -= units;
        if (left < 0) throw ItemQueryStopped.make({});
      },
    },
  };
  try {
    evaluate(plan.root, item, clock);
    return { stopped: false, charges: charged };
  } catch (error) {
    if (!Predicate.isTagged(error, "ItemQueryStopped")) throw error;
    return { stopped: true, charges: charged };
  }
}

it.each([
  ["date", "2024-02-29", "2024-02-30"],
  ["duration", "P1D", "P1Q"],
] as const)(
  "reserves the same work for a rejected %s parse",
  (name, valid, invalid) => {
    const attempt = (title: string, limit = Infinity) =>
      charges(`${name}(title)`, workItem({ title }), limit);
    expect(attempt(invalid)).toEqual(attempt(valid));
    const refused = attempt(invalid, WORK_UNITS.parseTemporal);
    expect(refused.stopped).toBe(true);
    expect(refused.charges.at(-1)).toBe(WORK_UNITS.parseTemporal);
  },
);

it("charges Aho-Corasick again when a failed prefix retries at the root", () => {
  const pattern = Array.from(
    "0123456789ABCDEFGHIJKLMNOPQRST",
    (c) => `${c}Q`,
  ).join("|");
  const count = (title: string) =>
    charges(
      `/${pattern}/.matches(title)`,
      workItem({ title }),
      Infinity,
    ).charges.reduce((a, b) => a + b, 0);
  const length = 10_000;
  const miss = count("~".repeat(length));
  expect(miss).toBeGreaterThanOrEqual(length);
  expect(count("S".repeat(length)) - miss).toBeGreaterThanOrEqual(length - 1);
});

it("can stop in a DFA rune class lookup before the last rune", () => {
  const filter = String.raw`/[\p{Lu}][\p{Ll}][\p{Lo}][\p{Nd}][\p{Po}][\p{Sm}][\p{So}][\p{Mn}]z/u.matches(title)`;
  const run = (unit: string) =>
    charges(filter, workItem({ title: `${unit.repeat(10_000)}z` }), 30_000);
  expect(run("S").stopped).toBe(false);
  expect(run("中").stopped).toBe(true);
});

it("reserves the tag list before reading the first name", () => {
  const item = workItem({});
  const read = vi.fn(() => "tag");
  const tags = Array.from({ length: 100 }, () => ({
    get name() {
      return read();
    },
    type: 0 as const,
  }));
  const row = { ...item, hydrated: { ...item.hydrated, tags } };
  expect(charges("tags.length", row, 100).stopped).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(charges("tags.length", row, Infinity).stopped).toBe(false);
  expect(read).toHaveBeenCalledTimes(tags.length);
});

it("refuses a split before allocating the parts", () => {
  const title = "a".repeat(100_000);
  const { root } = planned('title.split("")');
  const item = workItem({ title });
  using split = vi.spyOn(String.prototype, "split");
  expect(() =>
    evaluate(root, item, { ...QUERY_CLOCK, work: counting(10_000)() }),
  ).toThrow(ItemQueryStopped);
  expect(split).not.toHaveBeenCalled();
});

it("refuses surrogate conversion before replacing the first unit", () => {
  const { root } = planned("/^./.matches(title)");
  const item = workItem({ title: "😀".repeat(50_000) });
  using replace = vi.spyOn(String.prototype, "replaceAll");
  expect(() =>
    evaluate(root, item, { ...QUERY_CLOCK, work: counting(500_000)() }),
  ).toThrow(ItemQueryStopped);
  expect(replace).not.toHaveBeenCalled();
});

it("reserves each nested list before flat copies its children", () => {
  const filter = "[[1,2,3,4,5],[6,7,8]].flat()";
  const item = workItem({});
  const full = charges(filter, item, Infinity).charges;
  const first = 5 * WORK_UNITS.listElement;
  const second = 3 * WORK_UNITS.listElement;
  expect(full.slice(-3)).toEqual([
    first,
    second,
    WORK_UNITS.node + first + second,
  ]);
  const throughFirst = full.slice(0, -2).reduce((sum, units) => sum + units, 0);
  const refused = charges(filter, item, throughFirst);
  expect(refused.stopped).toBe(true);
  expect(refused.charges.at(-1)).toBe(second);
});

it.each(["reverse()", "slice(1)"])(
  "reserves a non-text list before %s",
  (method) => {
    const result = charges(
      `[1,true,null,4,5].${method}`,
      workItem({}),
      Infinity,
    );
    expect(result.charges.at(-2)).toBe(5 * WORK_UNITS.listElement);
  },
);

it.each(['"a"[title]', "key.isType(title)"])(
  "refuses JSON escaping before it starts in %s",
  (filter) => {
    const title = "\\".repeat(100_000);
    const { root } = planned(filter);
    const item = workItem({ title });
    using stringify = vi.spyOn(JSON, "stringify");
    expect(() =>
      evaluate(root, item, { ...QUERY_CLOCK, work: counting(500_000)() }),
    ).toThrow(ItemQueryStopped);
    expect(stringify).not.toHaveBeenCalledWith(title);
  },
);

it("reserves the dictionary of named captures per match", () => {
  const pattern = Array.from({ length: 20 }, (_, i) => `(?<g${i}>a)`).join("|");
  const regexp = linearRegExp(pattern, "g");
  if (!(regexp instanceof RegExp)) throw Error(regexpRule(regexp));
  const costs: number[] = [];
  meteredSearches({ charge: (cost) => costs.push(cost) }, () =>
    "aa".replace(regexp, () => ""),
  );
  expect(
    costs.filter((units) => units === 20 * WORK_UNITS.namedCapture),
  ).toHaveLength(2);
  const query = charges(
    `title.replace(/${pattern}/g,"$<g0>")`,
    workItem({ title: "aa" }),
    Infinity,
  );
  expect(query.charges).not.toContain(20 * WORK_UNITS.namedCapture);
});

it("stops partway through flattening before charging a complete result", () => {
  const result = charges(
    'title.slice(0,80000).split("").flat()',
    workItem({ title: "a".repeat(100_000) }),
    540_000,
  );
  expect(result.stopped).toBe(true);
  expect(result.charges.at(-1)).toBe(WORK_UNITS.listElement);
});

it.each(['.join("")', ".toString()", ' + ""'])(
  "rejects a nested expansion without joining any intermediate list for %s",
  (tail) => {
    const pattern = `/[${"a".repeat(4094)}]/`;
    const { root } = planned(
      `key.repeat(2).slice(0,11).split("").reduce([acc,acc],${pattern})${tail}`,
    );
    const item = workItem({});
    using join = vi.spyOn(Array.prototype, "join");
    const result = evaluate(root, item, QUERY_CLOCK);
    expect(join).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      type: "error",
      fault: { code: "argument-out-of-range" },
    });
  },
);

it("can interrupt a shared list before walking all of its branches", () => {
  let visits = 0;
  const leaf = [
    {
      get type() {
        visits++;
        return "duration" as const;
      },
      duration: Temporal.Duration.from("P1D"),
    },
  ];
  const branch = Array.from({ length: 100 }, () => leaf);
  expect(() =>
    workForValueOccurrence([branch, branch], counting(20)()),
  ).toThrow(ItemQueryStopped);
  expect(visits).toBeLessThan(100);
});

it("charges every visit to the index of a literal list", () => {
  const count = (creators: string[]) =>
    charges(
      '["x"].containsAny(creators)',
      workItem({ creators }),
      Infinity,
    ).charges.reduce((a, b) => a + b, 0);
  const misses = Array.from({ length: 100 }, () => "a");
  expect(
    count(misses) - count(["x", ...misses.slice(1)]),
  ).toBeGreaterThanOrEqual(99 * WORK_UNITS.comparison);
});

const SEARCHES: readonly [kind: string, filter: string][] = [
  ["split", "title.split(/a[^!]*!|a/).length < 0"],
  ["a global replace", 'title.replace(/a(?:.*!)?/g, "").length < 0'],
];

describe("a regular expression whose searches read the rest of the text", () => {
  it.each(SEARCHES)(
    "stops in the call to %s, at the limit",
    (_kind, filter) => {
      const { stopped, charges: charged } = charges(
        filter,
        workItem({ title: "a".repeat(40_000) }),
        1_000_000,
      );
      expect(stopped).toBe(true);
      const [largest, ...batches] = charged.toSorted((a, b) => b - a);
      expect(largest).toBeLessThan(1_000_000);
      expect(Math.max(...batches)).toBeLessThan(10_000);
    },
  );
});

describe("the work units of each member of the language", () => {
  const MEMBERS = [
    ...METHOD_ENTRIES.map(([type, name]) => `${type}.${name}`),
    ...PROPERTY_ENTRIES.map(([type, name]) => `${type}.${name}`),
    ...GLOBAL_FUNCTION_NAMES.map((name) => `function.${name}`),
    ...BINARY_OPERATORS.map((operator) => `operator.${operator}`),
    ...UNARY_OPERATORS.map((op) =>
      op === "-" ? "operator.unary -" : `operator.${op}`,
    ),
    "operator.[]",
  ];

  it("has a load of work-units.bench.ts for each function, method, property and operator", () => {
    const loaded = new Set<string>(WORK_CASES.map(({ member }) => member));
    expect(MEMBERS.filter((member) => !loaded.has(member))).toEqual([]);
    expect([...loaded].filter((member) => !MEMBERS.includes(member))).toEqual(
      [],
    );
  });

  it.each(WORK_CASES.map((load) => [load.member, load.variant, load] as const))(
    "charges %s on %s at least the units of its CPU time",
    (_member, _input, load) => {
      const { stopped } = charges(load.filter, workItem(load.item), load.units);
      expect(stopped).toBe(true);
    },
  );
});

describe("the text rate of each member of the language", () => {
  const table = measured as Pick<RateTable, "worst"> & {
    readonly counts: Readonly<Record<string, readonly number[]>>;
  };
  const members = SWEPT_MEMBERS.map(({ member }) => member);

  it("has a rate from the sweep of work-units.bench.ts for each function, method, property and operator", () => {
    expect(
      members.filter(
        (member) => !TEXT_RATES.has(member) || !table.worst[member]?.peak,
      ),
    ).toEqual([]);
    expect(
      [...TEXT_RATES.keys()].filter((member) => !members.includes(member)),
    ).toEqual([]);
  });

  it("charges the slowest call of the sweep of each member at least its time", () => {
    const slow = Object.entries(table.worst).flatMap(([member, kinds]) =>
      Object.values(kinds).flatMap((row) => {
        const units = chargedUnits(row, TEXT_RATES.get(member));
        return row.ns > WORK_UNIT_NS * RATE_TARGET * units
          ? [`${row.host} | ${row.row}: ${(row.ns / units).toFixed(1)} ns`]
          : [];
      }),
    );
    expect(slow).toEqual([]);
  });

  it("counts the code units of each call as the sweep counted them", () => {
    expect(caseCounts()).toEqual(table.counts);
  });

  const reading = sweepCases().filter(({ member, read }) => {
    const rate = TEXT_RATES.get(member);
    return (
      read.length > 0 &&
      rate !== undefined &&
      rate.ascii > 0 &&
      rate.mixed > 0 &&
      rate.other > 0
    );
  });
  it.each(reading.map((sweepCase) => [caseId(sweepCase), sweepCase] as const))(
    "charges %s for each code unit that it reads, at the rate of its kind of text",
    (_id, sweepCase) => {
      const length = readLength(sweepCase, COUNT_SIZE);
      for (const textClass of COUNT_CLASSES) {
        const { asciiText, mixedText, otherText } = countText(
          sweepCase,
          classItems(textClass, COUNT_SIZE)(sweepCase),
        );
        const ascii = isAsciiClass(textClass);
        expect(ascii ? asciiText : mixedText).toBeGreaterThanOrEqual(length);
        expect(otherText).toBeGreaterThanOrEqual(ascii ? 0 : length / 2);
      }
    },
  );
});

const captures = 48;
const references = Array.from({ length: captures }, (_, i) => `$${i + 1}`).join(
  "",
);
const repeatedNeedles = Array.from({ length: 65 }, () => '"z"').join(",");
const requestedNames = Array.from({ length: 64 }, (_, i) =>
  JSON.stringify(`${i} b c d e f g h i j k l m n o p q r s t u v w`),
).join(",");
const withinCloudBudget = [
  [
    "different tuple prefixes",
    '![[1,key.repeat(550).split("").map(duration("1d"))]].containsAny(1,2,[2,0])',
  ],
  [
    "different prefixes in unique",
    '[0,1,2,3,4,5,6,7,[1,key.repeat(500).split("").map(duration("1d"))],[2,0]].unique().length == 10',
  ],
  [
    "alternating references",
    '"a".replace(/(a)/g,"$1$&".repeat(key.length*625).repeat(24)).length == 240000',
  ],
  [
    "repeated missing needles",
    `!"a".repeat(key.length*1250).repeat(60).containsAny(${repeatedNeedles},"aab")`,
  ],
  [
    "repeated matching needles",
    `("a".repeat(key.length*1250).repeat(60)+"z").containsAll(${repeatedNeedles},"aaz")`,
  ],
  [
    "three short names",
    `"a".repeat(13).split("").map(["a","a","a"].named(${requestedNames})).length == 13`,
  ],

  [
    "nested durations",
    '![key.repeat(650).split("").map(duration("1d"))].containsAny(1,2,3)',
  ],
  [
    "nested lists",
    '![key.repeat(7000).split("").map([index])].containsAny(1,2,3)',
  ],
  [
    "unique tree",
    '[0,1,2,3,4,5,6,7,key.repeat(7000).split("").map([index])].unique().length == 9',
  ],
  [
    "first candidate",
    'key.repeat(10000).repeat(5).split("").containsAny(key[0],key[1])',
  ],
  [
    "equal lists",
    '"aaaaa".repeat(key.length*1250).split("").map([value]).unique().length == 1',
  ],
  ["first receiver", 'key.repeat(10000).repeat(4).split("").named(key[0])'],
  [
    "unused template",
    'key.replace(/!/g,"$a".repeat(key.length*1250).repeat(32)) == key',
  ],
  [
    "first needle",
    '"a".repeat(key.length*1250).repeat(90).containsAny("a","b","c","d","e")',
  ],
  [
    "later hit",
    'key.split("").containsAny(key[1],key.repeat(10000).repeat(2).split(""))',
  ],
  [
    "nested candidate",
    'key.split("").containsAny(key[1],key.repeat(10000).split("").map([value]))',
  ],
  ["first miss", '!key.repeat(10000).repeat(4).split("").containsAll("!","?")'],
  [
    "text miss",
    '!"a".repeat(key.length*1250).repeat(90).containsAny("aaaaaaab","b","c","d","e")',
  ],
  [
    "text first miss",
    '!"a".repeat(key.length*1250).repeat(90).containsAll("aaaaaaab","b","c","d","e")',
  ],
  [
    "duplicate instants",
    'key.repeat(697).split("").map(date("2021-01-01T00:00:00Z")).unique().length == 1',
  ],
  [
    "duplicate patterns",
    `key.repeat(5000).split("").map(/${"a".repeat(128)}/).unique().length == 1`,
  ],
  [
    "literal dollars",
    'key.replace(/./,"$a".repeat(key.length*1250).repeat(48)).length > 0',
  ],
  [
    "escaped dollars",
    'key.replace(/./,"$$".repeat(key.length*1250).repeat(44)).length > 0',
  ],
  [
    "first name",
    `[key].named(key,${Array.from({ length: 166 }, () => "key.repeat(32)").join(",")})`,
  ],
  [
    "active captures",
    `key.repeat(6).replace(/${"(.)".repeat(captures)}/,"$1".repeat(key.length*1250).repeat(16)+"${references}").length > 0`,
  ],
] as const;

it.each(withinCloudBudget)(
  "matches within one Cloud work allowance for %s",
  (_, filter) => {
    const { root } = planned(filter);
    expect(
      evaluate(root, workItem({}), {
        ...QUERY_CLOCK,
        work: counting(5_400_000)(),
      }),
    ).toBe(true);
  },
);

it("stops mixed lists with long equal prefixes inside one Cloud allowance", () => {
  const size = 768;
  const prefix = "é".repeat(size);
  const keys = (start: number) =>
    Array.from(
      { length: size },
      (_, i) => `${prefix}${String(start + i).padStart(4, "0")}`,
    );
  const zeros = Array.from({ length: size * size }, () => 0);
  for (const call of [
    {
      subject: [0, ...keys(0), ...zeros.slice(0, zeros.length / 2)],
      name: "unique",
      args: [],
    },
    {
      subject: keys(0),
      name: "containsAny",
      args: [[...keys(size), ...zeros]],
    },
  ]) {
    const method = methodOf("list", call.name)!;
    expect(() =>
      invoke(method, call, { ...QUERY_CLOCK, work: counting(5_400_000)() }),
    ).toThrow(ItemQueryStopped);
  }
});
