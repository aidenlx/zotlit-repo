import { expect, it } from "vitest";

import { COST_SHAPES, RATE_LIMIT } from "./__fixtures__/cost-search.ts";
import {
  FLAG_SET,
  PatternMaker,
  seeded,
  textFor,
} from "./__fixtures__/patterns.ts";
import { classItems, sweepCases } from "./__fixtures__/rate-sweep.ts";
import { workItem } from "./__fixtures__/work-cases.ts";
import { ANNOTATION_FIELDS } from "./annotation-fields.ts";
import { ATTACHMENT_FIELDS } from "./attachment-fields.ts";
import type { QueryItem } from "./fields.ts";
import { BUILT_IN_NAMES, fieldDefinition } from "./fields.ts";
import { evaluate } from "./filter-evaluate.ts";
import { planFilter } from "./filter-plan.ts";
import { NOTE_FIELDS } from "./note-fields.ts";

interface Sample {
  filter: string;
  item: QueryItem;
  input: string;
  fresh?: boolean;
}

const now = Temporal.Instant.from("2024-07-15T12:00:00Z");
const cases = sweepCases();
const names = Array.from(
  { length: 5000 },
  (_, i) => `tag-${(i * 7919) % 5000}`,
);

function family(rects = 1000): QueryItem {
  const parent = workItem({
    title: "a".repeat(200),
    tags: names,
    collections: names,
    creators: names,
  });
  const scan = { ...parent.scan, libraryID: 1, parent: parent.scan };
  const details = {
    itemID: 2,
    key: "BBBB2222",
    libraryID: 1,
    parentItemID: 1,
    linkMode: 0,
    path: "paper.pdf",
    contentType: "application/pdf",
    dateAdded: now,
    dateModified: now,
    title: "paper",
    url: null,
  } as const;
  const attachmentRecord = {
    parent,
    groupID: null,
    scan: { ...scan, lastRead: 1 },
    file: { path: null, exists: false },
    attachment: { tags: names, details },
  };
  const annotation = {
    parent,
    groupID: null,
    attachmentRecord,
    scan: {
      ...scan,
      attachmentID: 2,
      attachmentKey: details.key,
      attachmentDateAdded: 1,
      attachmentDateModified: 1,
      attachmentLastRead: 1,
      sortIndex: "00001",
    },
    annotation: {
      tags: names,
      details: {
        itemID: 3,
        type: 1,
        text: "hi",
        comment: "",
        authorName: null,
        color: "#ffd400",
        pageLabel: "1",
        position: JSON.stringify({
          pageIndex: 0,
          rects: Array.from({ length: rects }, () => [1, 2, 3, 4]),
        }),
        attachment: details,
      },
    },
  } as const;
  return {
    ...parent,
    hydrated: {
      ...parent.hydrated,
      fields: new Map([
        ...parent.hydrated.fields,
        ["date", "2020-01-01 2020"],
        ["accessDate", "2020-01-01"],
      ]),
    },
    annotations: [annotation],
    attachments: [attachmentRecord],
    notes: [{ parent, groupID: null, scan: { ...scan, title: "hi" } }],
  };
}

function* fields(): Generator<Sample> {
  const item = family();
  yield {
    filter: "annotations[0].pageIndex",
    item: family(1),
    input: "one rectangle",
  };
  yield {
    filter: "date",
    item: {
      ...item,
      hydrated: {
        ...item.hydrated,
        fields: new Map([["date", "a".repeat(100_000)]]),
      },
    },
    input: "unparsed date",
  };
  for (const unit of ["a", "é", "\u0301"]) {
    const prefix = unit.repeat(256);
    const labels = names.slice(0, 128).map((name) => `${prefix}${name}`);
    yield {
      filter: "tags.length",
      item: workItem({ tags: labels }),
      input: `common prefix ${unit}`,
      fresh: true,
    };
  }
  for (const name of BUILT_IN_NAMES) {
    if (fieldDefinition(name)?.filter)
      yield { filter: name, item, input: "first read", fresh: true };
  }
  for (const [list, registry] of [
    ["annotations", ANNOTATION_FIELDS],
    ["attachments", ATTACHMENT_FIELDS],
    ["notes", NOTE_FIELDS],
  ] as const) {
    for (const [name, field] of registry)
      if (field.filter)
        yield {
          filter: `${list}[0].${name}`,
          item,
          input: "child",
          fresh: true,
        };
    yield {
      filter: `title.split("").map(${list}.length).length`,
      input: "500 rows",
      item: {
        ...item,
        [list]: Array.from({ length: 500 }, () => item[list]![0]!),
      },
    };
  }
  for (const filter of [
    "tags.length",
    "collections.length",
    'custom["label"]',
    "firstAuthor.fullName",
    "notes[0].item.title",
    "annotations[0].attachment.tags",
    'hasTag("x")',
    'hasColor("yellow")',
  ])
    yield { filter, item, input: "relations", fresh: true };
}

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxy";
const branches = (count: number, write: (c: string) => string) =>
  Array.from(alphabet.slice(0, count), write).join("|");
function* expressions(): Generator<Sample> {
  const mixed =
    "αβγδεζηθικλμνξοπρστυφχψω漢字仮名かな한글😀😁😂😃😄😅😆😇אاअกက\u2000℀∀─☀";
  const random = seeded(42);
  const title = Array.from(
    { length: 100_000 },
    () => mixed[Math.floor(random() * mixed.length)],
  ).join("");
  yield {
    filter: String.raw`/[\p{Lu}][\p{Ll}][\p{Lo}][\p{Nd}][\p{Po}][\p{Sm}][\p{So}][\p{Mn}]z/u.matches(title)`,
    item: workItem({ title: `${title}z` }),
    input: "mixed scripts",
  };
  for (const [literal, unit] of [
    [`/${branches(30, (c) => `z${c}0`)}/`, "z"],
    [`/${branches(60, (c) => `${c}Q`)}/`, "~"],
    [String.raw`/\b\w+\s*\d?\b/u`, "a "],
    ["/^a.*?$/ms", "ab"],
    ["/a[ab]{16}z/", "aab"],
    [String.raw`/S\r\B/sd`, "S"],
    ["/Sz/", "S"],
    ["/(?<=x)a/", "xa"],
    ["/(?<!b)a/", "ba"],
    ["/(?:a|b)+?/", "b"],
    ["/[^ab]/", "ab"],
    ["/(?i:a)b/", "A"],
    [`/^${"()".repeat(60)}a/`, "a"],
    [`/${"(?<a>b)|".repeat(48)}(?<a>a)/`, "a"],
  ] as const) {
    const item = workItem({ title: unit.repeat(100_000 / unit.length) });
    yield { filter: `${literal}.matches(title)`, item, input: unit };
  }
}

function* corpus(): Generator<Sample> {
  yield* fields();
  yield* expressions();
  for (const filter of [
    String.raw`title.replace(/S\b/gid,"$1$<n0>")`,
    String.raw`title.split(/\bS/gid)`,
  ]) {
    for (const length of [1000, 1024, 10_000])
      yield {
        filter,
        item: workItem({ title: "S".repeat(length) }),
        input: `${length} S characters`,
      };
  }
  for (const unit of ["S", "中"]) {
    for (const length of [2, 6, 7, 256]) {
      const item = workItem({
        title: unit.repeat(10_000),
        extra: `${unit.repeat(length - 1)}z`,
      });
      for (const method of [
        "contains(extra)",
        "containsAny(extra)",
        "containsAll(extra)",
        "split(extra)",
        'replace(extra,"x")',
      ])
        yield {
          filter: `title.${method}`,
          item,
          input: `repeated ${unit}, needle length ${length}`,
        };
    }
  }
  for (const [member, variant, unit, size] of [
    ["list.contains", 'two "x"', "\u0300\u0316", 10_000],
    ["operator.<=", "text second case", "$<a>", 1000],
  ] as const) {
    const test = cases.find(
      (test) => test.member === member && test.variant === variant,
    )!;
    yield {
      filter: test.filter,
      item: classItems({ name: unit, units: [unit] }, size)(test),
      input: JSON.stringify({ unit, size, variant }),
    };
  }
  for (const filter of [
    'title.split("").map([[value],[value]]).flat().length',
    'title.replace(/(?<a>b)|(?<a>a)/g,"$<a>")',
    '["a","b"].contains(title)',
  ])
    yield { filter, item: workItem({ title: "a".repeat(1000) }), input: "a" };
  for (const shape of COST_SHAPES) {
    const size = shape.kind === "literal" ? 4096 : 10_000;
    const filter =
      typeof shape.filter === "string" ? shape.filter : shape.filter(size);
    yield { filter, item: shape.item(size), input: shape.name };
  }
}

function cpuNs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
}

function measure({ filter, item, fresh }: Sample) {
  const plan = planFilter(filter);
  if ("kind" in plan) throw new Error(`${filter} ${JSON.stringify(plan)}`);
  const { root } = plan;
  let units = 0;
  const clock = {
    now,
    timeZone: "UTC",
    work: {
      charge(value: number) {
        units += value;
      },
    },
  };
  evaluate(root, item, clock);

  function batch(target: number) {
    units = 0;
    let ns = 0;
    let count = 1;
    do {
      // readOnce caches by item identity. Keep fixture construction outside the timer.
      const rows = fresh
        ? Array.from({ length: count }, () => ({ ...item }))
        : undefined;
      const start = cpuNs();
      for (let i = 0; i < count; i++) evaluate(root, rows?.[i] ?? item, clock);
      ns += cpuNs() - start;
      count *= 2;
    } while (ns < target);
    return ns / units;
  }
  // As in cost-search, confirm a slow screen with longer batches to amortize JIT and GC.
  const best = (target: number) =>
    Math.min(batch(target), batch(target), batch(target));
  const rate = best(250_000);
  return rate > RATE_LIMIT ? best(5_000_000) : rate;
}

function* generated(seed: number): Generator<Sample> {
  const random = seeded(seed);
  const pick = <T>(options: readonly T[]) =>
    options[Math.floor(random() * options.length)]!;
  while (true) {
    const test = pick(cases);
    const unit = pick([
      "a",
      "\u0300\u0316",
      "ß",
      "\ud800",
      "😀",
      "$<a>",
      "中",
      "\ufdfa",
      " ",
    ]);
    const size = pick([64, 1000, 10_000]);
    const item = classItems({ name: unit, units: [unit] }, size)(test);
    yield {
      filter: test.filter,
      item,
      input: JSON.stringify({ unit, size, variant: test.variant }),
    };

    const flags = FLAG_SET.filter(() => random() < 0.5).join("");
    const pattern = new PatternMaker(random, flags.includes("u")).alternation(
      2,
    );
    const literal = `/${pattern}/${flags}`;
    const filter = pick([
      `${literal}.matches(title)`,
      `title.split(${literal})`,
      `title.replace(${literal}, "$1$<n0>")`,
    ]);
    // The differential generator also produces syntax the linear engine rejects.
    if ("kind" in planFilter(filter)) continue;
    const text = textFor(random, pattern) || "a";
    yield {
      filter,
      item: workItem({ title: text.repeat(128) }),
      input: JSON.stringify({ text, repetitions: 128 }),
    };
  }
}

it(
  "keeps generated queries within the evaluator CPU budget",
  { timeout: 120_000 },
  async ({ annotate }) => {
    const failures: { filter: string; input: string; rate: number }[] = [];
    let peak = 0;
    function check(sample: Sample) {
      const rate = measure(sample);
      peak = Math.max(peak, rate);
      if (!(rate <= RATE_LIMIT))
        failures.push({ filter: sample.filter, input: sample.input, rate });
    }
    let fixed = 0;
    for (const sample of corpus()) {
      check(sample);
      fixed++;
    }
    let random = 0;
    const seed = Number(
      process.env.ZOTLIT_RATE_SEED ?? Math.floor(Math.random() * 2 ** 32),
    );
    const end = performance.now() + 2000;
    for (const sample of generated(seed)) {
      check(sample);
      random++;
      if (performance.now() >= end) break;
    }
    await annotate(JSON.stringify({ fixed, seed, random, peak }));
    expect(failures).toEqual([]);
  },
);
