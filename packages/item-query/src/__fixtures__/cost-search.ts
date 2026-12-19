import { caseId, classItems, RATE_TARGET, sweepCases } from "./rate-sweep.ts";
import { workItem } from "./work-cases.ts";

import { evaluate } from "#filter-evaluate.ts";
import { planFilter } from "#filter-plan.ts";
import { LITERAL_BYTES } from "#literal-limit.ts";
import { MemoryBudget } from "#memory-budget.ts";
import { MAX_TEXT_LENGTH } from "#text-limit.ts";
import { WORK_UNIT_NS } from "#work-budget.ts";

interface Shape {
  readonly member: string;
  readonly name: string;
  readonly filter: string | ((size: number) => string);
  readonly kind: "registry" | "stress" | "literal";
  readonly item: (size: number) => ReturnType<typeof workItem>;
}

export function equivalentNameRequests(size: number) {
  const ids = Array.from({ length: size }, (_, i) => String(10_000 + i));
  const punctuation = "!.,:;?-/()";
  return {
    names: ids.map((id, i) => `${i % 2 === 0 ? "a" : "b"} ${id}`),
    requests: ids.flatMap(id => [
      `a b${id.replaceAll(/\d/g, digit => punctuation[Number(digit)]!)}`,
      `${id} z`,
    ]),
  };
}

function* shapes(): Generator<Shape> {
  for (const test of sweepCases()) {
    for (const units of test.longs.length > 0 ? ["a", "a é ", "$<x>"] : ["a"]) {
      yield {
        kind: "registry",
        member: test.member,
        name: `${caseId(test)} | ${units}`,
        filter: test.filter,
        item: (size) => classItems({ name: units, units: [units] }, size)(test),
      };
    }
  }
  const numbers = 'title.split("").map(index)';
  for (const [member, filter] of [
    ["list.unique", `${numbers}.unique()`],
    ["list.containsAny", `${numbers}.containsAny(${numbers}.map(-index-1))`],
    ["list.containsAll", `${numbers}.containsAll(${numbers}.reverse())`],
    ["list.named", 'title.split(",").named("Ada z","Li z","Müller z","王明","Ann z")'],
    ["string.replace", "title.replace(/(?<absent>b)?a/g,extra)"],
    ["string.containsAny", 'title.containsAny("b","c","d","e","f")'],
    ["string.containsAll", 'title.containsAll("a","aa","aaa","aaaa","aaaaa")'],
  ] as const) {
    yield {
      kind: "registry",
      member,
      name: `indexed ${member}`,
      filter,
      item: size => workItem({
        title: member === "list.named" ? "Ada Li,".repeat(Math.ceil(size/7)) : "a".repeat(size),
        extra: "$<absent>".repeat(Math.ceil(size/9)),
      }),
    };
  }
  for (const length of [16_383, 16_384]) {
    const keys = `title.split("").map(abstractNote.slice(index,index + ${length}))`;
    for (const [member, filter] of [
      ["list.unique", `${keys}.unique()`],
      ["list.containsAny", `["z"].containsAny(${keys})`],
      ["list.containsAny", `key.split("").containsAny(${keys})`],
    ] as const)
      yield {
        kind: "registry",
        member,
        name: `primitive ${filter} / ${length} common prefix`,
        filter,
        item(size) {
          const title = "x".repeat(size / 200);
          return workItem({ title, abstractNote: `${"x".repeat(length - 1)}y${title}` });
        },
      };
  }
  for (const [label, pattern, divisor] of [
    ["bounded repeat", "(a)(b{0,90})", 26],
    ["Unicode properties", `(a)(${"\\p{L}?".repeat(47)})`, 25_000],
  ] as const)
    yield {
      kind: "registry",
      member: "string.replace",
      name: `primitive alternating captures / ${label}`,
      filter: `title.split("").map("a".replace(/${pattern}/gu,if(value == "a","$1","$2")))`,
      item: size => workItem({ title: "ab".repeat(Math.ceil(size / divisor)) }),
    };
  yield {
    kind: "registry",
    member: "list.named",
    name: "primitive equivalent word sets",
    filter(size) {
      const { requests } = equivalentNameRequests(size / 50);
      return `creators.named(${requests.map(request => `${JSON.stringify(request)}.repeat(key.length - 7)`).join(",")})`;
    },
    item: size => workItem({ creators: equivalentNameRequests(size / 50).names }),
  };
  const references = Array.from({ length: 49 }, (_, i) => `$${i + 1}`).join("");
  for (const [member, filter, length] of [
    ["list.unique", "creators.unique()"],
    ["list.contains", "creators.contains(extra)"],
    ["list.containsAny", "creators.containsAny(tags)"],
    ["list.containsAll", "creators.containsAll(creators)"],
    ["list.unique", "creators.map([value]).unique()"],
    ["list.unique", "creators.map(index % 2 == 0).unique()"],
    ["list.unique", "creators.map(firstAuthor).unique()"],
    ["list.unique", "creators.map(duration(\"P1D\")).unique()"],
    ["list.unique", "creators.map(date(\"2021-01-01\")).unique()"],
    ["list.unique", "creators.map(/a/i).unique()"],
    ["list.unique", 'abstractNote.split(",").unique()'],
    ["list.named", 'creators.named("a b","a c","a d")'],
    ["string.containsAny", 'title.containsAny("aaaab","aaac","aad","abc")'],
    ["string.replace", 'title.replace("a","")'],
    ["string.replace", 'title.replace(/a(b)?/g,"$1")'],
    ["string.replace", 'title.replace(/a(?:.*!)?/g,"")', Math.sqrt],
    ["string.replace", `title.replace(/a${"(b)?".repeat(49)}/g,"${references}")`, (size: number) => size / 20],
  ] as const) {
    yield {
      kind: "registry",
      member,
      name: `primitive ${filter}`,
      filter,
      item(size) {
        const prefix = "x".repeat(size / 100);
        const keys = Array.from({ length: 100 }, (_, i) => `${prefix}${String(i).padStart(3, "0")}`);
        return workItem({
          title: "a".repeat(length ? length(size) : size),
          abstractNote: keys.join(","),
          creators: keys,
          tags: keys.map(key => `${key}!`),
          extra: `${prefix}999`,
        });
      },
    };
  }
  for (const token of ["$<", "$1", "$<group>", "$$", "$&", "$01", "$<a$1>"]) {
    for (const matches of ["miss", "one", "many"]) {
      yield {
        kind: "stress",
        member: "string.replace",
        name: `template ${token} / ${matches}`,
        filter: "abstractNote.replace(/(?<group>a)/g, title)",
        item: (size) =>
          workItem({
            title: token.repeat(Math.floor(size / token.length)),
            abstractNote:
              matches === "miss"
                ? "b"
                : "a".repeat(matches === "one" ? 1 : Math.ceil(size / 64)),
          }),
      };
    }
  }
  const named = Array.from({ length: 49 }, (_, i) => `(?<g${i}>a)`).join("|");
  const captures = Array.from({ length: 49 }, () => "(a)").join("|");
  const branches = Array.from({ length: 38 }, () => "(xa)").join("|");
  for (const [member, filter] of [
    ["string.replace", `title.replace(/${named}/g, "$<g0>")`],
    ["string.replace", `title.replace(/${captures}/g, "$1")`],
    ["string.split", `title.split(/${named}/).length`],
    ["regexp.matches", `/${branches}|z/g.matches(title)`],
  ] as const)
    yield {
      kind: "registry",
      member,
      name: `NFA capture copies / ${filter}`,
      filter,
      item: (size) =>
        workItem({
          title: member === "regexp.matches" ? `${"x".repeat(size)}z` : "a".repeat(size / 10),
        }),
    };
  yield {
    kind: "stress",
    member: "operator.[]",
    name: "escaped string index",
    filter: '"a"[title]',
    item: (size) => workItem({ title: "\\".repeat(size) }),
  };
  for (const words of [1, 32, 128]) {
    for (const names of [1, 16]) {
      yield {
        kind: "stress",
        member: "list.named",
        name: `name end / ${words} words / ${names} names`,
        filter: `[title].named(${[...Array.from({ length: names - 1 }, () => '"x"'), "extra"].join(",")})`,
        item: (size) =>
          workItem({
            title: `${"a ".repeat(size / 2 - 1)} z`,
            extra: "z ".repeat(words),
          }),
      };
    }
  }
  for (const test of sweepCases().filter(
    ({ member, variant }) =>
      member.startsWith("list.") && variant.startsWith("many"),
  )) {
    yield {
      kind: "stress",
      member: test.member,
      name: `split / ${caseId(test)}`,
      filter: test.filter.replace("creators", 'title.split("")'),
      item: (size) => workItem({ title: "ba".repeat(size / 2) }),
    };
  }
  for (const [member, filter] of [
    ["string.split", "title.split(/(a)/)"],
    ["string.lower", 'title.split("").map(value.lower()).join("")'],
    ["string.reverse", "title.reverse().lower().reverse()"],
    ["string.replace", 'title.replace(/(a)/g,"$1")'],
    ["list.reduce", 'title.split("").reduce(acc+1,0)'],
    ["list.unique", 'title.split("").map(index).slice(0,1000).unique()'],
  ] as const)
    yield {
      kind: "stress",
      member,
      name: filter,
      filter,
      item: (size) => workItem({ title: "a".repeat(size) }),
    };
  for (const [member, expression] of [
    ["regexp.matches", "/^./.matches(value)"],
    ["string.split", "value.split(/x/)"],
    ["string.replace", 'value.replace(/x/,"")'],
  ] as const)
    for (const unit of ["😀", "\ud800"]) {
      yield {
        kind: "registry",
        member,
        name: `changing ${unit === "😀" ? "emoji" : "surrogates"} / ${expression}`,
        filter: `[title,abstractNote].map(${expression}).length`,
        item: (size) => {
          const title = unit.repeat(size / unit.length);
          const last = unit === "😀" ? "😁" : "x";
          return workItem({ title, abstractNote: title.slice(0, -unit.length) + last });
        },
      };
    }
  for (const [member, expression] of [
    ["function.date", 'date("2024-02-30")'],
    ["function.duration", "duration(value)"],
  ] as const)
    yield {
      kind: "registry",
      member,
      name: `invalid ${expression}`,
      filter: `title.split("").map(${expression}).length`,
      item: (size) => workItem({ title: "a".repeat(size / 10) }),
    };
  for (const token of ["$<", "$1", "$<name>", "$$", "$&"]) {
    yield {
      kind: "literal",
      member: "string.replace",
      name: `literal template ${token}`,
      filter: (size) =>
        `title.replace(/(?<name>a)/g,"${token.repeat(Math.floor(size / token.length))}")`,
      item: () => workItem({ title: "a".repeat(token === "$<" ? 240 : 480) }),
    };
  }
  yield {
    kind: "literal",
    member: "string.replace",
    name: "literal pattern",
    filter: (size) => `title.replace(/[${"a".repeat(size - 2)}]/g,"")`,
    item: (size) => workItem({ title: "a".repeat(size) }),
  };
  yield {
    kind: "literal",
    member: "list.named",
    name: "literal names",
    filter: (size) =>
      `[title].named(${Array.from({ length: size / 256 }, (_, i) => JSON.stringify((i === size / 256 - 1 ? "z " : "x ").repeat(127))).join(",")})`,
    item: (size) => workItem({ title: `${"a ".repeat(size / 2 - 1)}z` }),
  };
  yield {
    kind: "literal",
    member: "list.unique",
    name: "literal distinct numbers",
    filter: (size) =>
      `[${Array.from({ length: Math.floor(size / 4) }, (_, i) => i).join(",")}].unique()`,
    item: () => workItem({}),
  };
}

export const COST_SHAPES = [...shapes()];

export interface Cost {
  readonly member: string;
  readonly name: string;
  readonly size: number;
  readonly units: number;
  readonly ns: number;
  readonly rate: number;
}

const now = Temporal.Instant.from("2024-07-15T12:00:00Z");

export function prepareCost(shape: Shape, size: number) {
  const { name } = shape;
  const filter =
    typeof shape.filter === "string" ? shape.filter : shape.filter(size);
  const plan = planFilter(filter);
  if ("kind" in plan)
    throw new Error(`Invalid cost case ${name}: ${plan.kind}`);
  const item = shape.item(size);
  let units = 0;
  const clock = {
    now,
    timeZone: "UTC",
    work: {
      memory: new MemoryBudget(Infinity),
      charge: (value: number) => {
        units += value;
      },
    },
  };
  return () => {
    units = 0;
    clock.work.memory.releaseScratch();
    evaluate(plan.root, item, clock);
    return units;
  };
}

function measureCost(
  shape: Shape,
  size: number,
  timing: { clock: () => number; batchNs: number },
): Cost {
  const { member, name } = shape;
  const run = prepareCost(shape, size);
  let units = run();
  let ns = Infinity;
  for (let round = 0; round < 3; round++) {
    const start = timing.clock();
    let reps = 0;
    let elapsed = 0;
    do {
      for (let i = 0; i < Math.max(1, reps); i++) units = run();
      reps += Math.max(1, reps);
      elapsed = timing.clock() - start;
    } while (elapsed < timing.batchNs);
    ns = Math.min(ns, elapsed / reps);
  }
  if (units <= 0) throw new Error(`No work charged for ${name}`);
  return { member, name, size, units, ns, rate: ns / units };
}

export const RATE_LIMIT = WORK_UNIT_NS * RATE_TARGET;
function sizesFor(shape: Shape, quick: boolean) {
  if (shape.kind === "literal")
    return [LITERAL_BYTES / 4, LITERAL_BYTES / 2, LITERAL_BYTES];
  if (shape.kind === "registry") return [10_000, 100_000];
  return quick ? [32_768, 131_072] : [32_768, 131_072, MAX_TEXT_LENGTH];
}

const absoluteLimits = { peak: RATE_LIMIT, increase: 1 };

export function violations(rows: readonly Cost[], limits = absoluteLimits) {
  return [...Map.groupBy(rows, (row) => row.name).values()].flatMap(
    (series) => {
      const first = series[0]!;
      const last = series.at(-1)!;
      const peak = series.reduce((a, b) => (a.rate > b.rate ? a : b));
      const growth = last.rate / first.rate;
      const rising = series
        .slice(1)
        .every((row, index) => row.rate > 1.25 * series[index]!.rate);
      return peak.rate > limits.peak ||
        (rising && growth > 2 && last.rate - first.rate > limits.increase)
        ? [{ ...peak, growth }]
        : [];
    },
  );
}

export interface SearchOptions {
  readonly quick: boolean;
  readonly batchNs: number;
}

export function sampleCost(
  shape: Shape,
  options: SearchOptions,
  clock: () => number,
) {
  const measure = (size: number, batchNs: number) =>
    measureCost(shape, size, { clock, batchNs });
  return {
    screen: sizesFor(shape, options.quick).map((size) =>
      measure(size, options.batchNs),
    ),
    confirm: (size: number) => measure(size, 20_000_000),
  };
}

export function confirmCost(
  { screen, confirm }: ReturnType<typeof sampleCost>,
  limits = absoluteLimits,
): Cost[] {
  if (violations(screen, limits).length === 0) return screen;
  const sizes = screen.map(({ size }) => size);
  if (sizes.length === 2)
    sizes.splice(1, 0, Math.round(Math.sqrt(sizes[0]! * sizes[1]!)));
  const firstPass = sizes.map(confirm);
  if (violations(firstPass, limits).length === 0) return firstPass;

  return sizes.map((size, index) => {
    const row = confirm(size);
    const previous = firstPass[index]!;
    return row.rate < previous.rate ? row : previous;
  });
}

export function searchCost(
  shape: Shape,
  options: SearchOptions,
  clock: () => number,
): Cost[] {
  return confirmCost(sampleCost(shape, options, clock));
}
