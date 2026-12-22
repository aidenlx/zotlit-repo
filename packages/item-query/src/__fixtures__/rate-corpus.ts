import type { QueryItem } from "#fields.ts";
import type { FilterValueType } from "#filter-values.ts";

import { COST_SHAPES } from "./cost-search.ts";
import {
  FLAG_SET,
  PatternMaker,
  mulberry32,
  textFromPatternChars,
} from "./patterns.ts";
import { classItems, sweepCases, SWEPT_MEMBERS } from "./rate-sweep.ts";
import { workItem } from "./work-cases.ts";

import { ANNOTATION_FIELDS } from "#annotation-fields.ts";
import { ATTACHMENT_FIELDS } from "#attachment-fields.ts";
import { BUILT_IN_NAMES, fieldDefinition } from "#fields.ts";
import { VALUE_TYPES } from "#filter-functions.ts";
import { planFilter } from "#filter-plan.ts";
import { NOTE_FIELDS } from "#note-fields.ts";

export interface Sample {
  filter: string;
  item: QueryItem;
  input: string;
  bypassFieldCache?: boolean;
}

export const now = Temporal.Instant.from("2024-07-15T12:00:00Z");
const cases = sweepCases();
const names = Array.from(
  { length: 5000 },
  (_, i) => `tag-${(i * 7919) % 5000}`,
);

export function family(rects = 1000): QueryItem {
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
      creators: parent.hydrated.creators!.map((creator, index) => ({
        ...creator,
        primary: index === names.length - 1,
        creatorType: index === names.length - 1 ? "author" : "editor",
      })),
      custom: new Map([
        ...names.map((name) => [name, name] as const),
        ["label", "a".repeat(100_000)],
      ]),
      fields: new Map([
        ...parent.hydrated.fields,
        ["date", "2020-01-01 2020"],
        ["accessDate", "2020-01-01"],
      ]),
    },
    customFieldNames: [...names, "label"],
    annotations: [annotation],
    attachments: [attachmentRecord],
    notes: [{ parent, groupID: null, scan: { ...scan, title: "hi" } }],
  };
}

function* fields(): Generator<Sample> {
  const item = family();
  yield {
    filter: "lastRead",
    input: "5000 attachments",
    item: { ...item, attachments: names.map(() => item.attachments![0]!) },
  };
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
      bypassFieldCache: true,
    };
  }
  for (const name of BUILT_IN_NAMES) {
    if (fieldDefinition(name)?.filter)
      yield { filter: name, item, input: "first read", bypassFieldCache: true };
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
          bypassFieldCache: true,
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
    yield { filter, item, input: "relations", bypassFieldCache: true };
}

const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxy";
const branches = (count: number, write: (c: string) => string) =>
  Array.from(alphabet.slice(0, count), write).join("|");
function* expressions(): Generator<Sample> {
  const mixed =
    "αβγδεζηθικλμνξοπρστυφχψω漢字仮名かな한글😀😁😂😃😄😅😆😇אاअกက\u2000℀∀─☀";
  const random = mulberry32(42);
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
    ["/^a$/m", "a\r\na\u2028"],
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

export function* corpus(): Generator<Sample> {
  yield* fields();
  yield* expressions();
  for (const filter of [
    "[1,2,3,4,5].reduce([acc,acc,acc,acc], [[]]).length",
    '[1,2,3,4,5].reduce([acc,acc], [title]) != "é"',
  ])
    yield {
      filter,
      item: workItem({ title: "a".repeat(20_000) }),
      input: "shared branches",
    };

  for (const filter of ['title.containsAny("x")', 'title != "x"'])
    yield {
      filter,
      item: workItem({ title: `${"a".repeat(99_999)}é` }),
      input: "one trailing accent",
    };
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

export function* generated(seed: number): Generator<Sample> {
  const random = mulberry32(seed);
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
    const maker = new PatternMaker(random, flags.includes("u"));
    const width = pick([8, 24, 48]);
    const roll = random();
    const pattern =
      roll < 0.1
        ? branches(width, (c) => `a${c}b`)
        : roll < 0.2
          ? `${"()".repeat(width)}${maker.literal(false)}`
          : maker.alternation(2);
    const literal = `/${pattern}/${flags}`;
    const replacement = pick([
      "$1$<n0>",
      "$$",
      "$&",
      "$01",
      "$<name>",
      "$1".repeat(32),
    ]);
    const filter = pick([
      `${literal}.matches(title)`,
      `title.split(${literal})`,
      `title.replace(${literal}, "${replacement}")`,
    ]);
    if ("kind" in planFilter(filter)) continue;
    const text = textFromPatternChars(random, pattern) || "a";
    const repetitions = pick([128, 1024, 4096]);
    yield {
      filter,
      item: workItem({ title: text.repeat(repetitions) }),
      input: JSON.stringify({ text, repetitions }),
    };
  }
}

const examples: Record<FilterValueType, readonly string[]> = {
  null: ["null"],
  number: ["1"],
  string: ['"x"'],
  boolean: ["false", "true"],
  date: ["today()"],
  duration: ['duration("P1D")'],
  regexp: ["/a/m"],
  record: ["attachments[0]"],
  error: ['number("x")'],
  list: [
    '["x","a"]',
    "[today(),today()]",
    '[duration("P1D"),duration("P1D")]',
    "[attachments[0],attachments[0]]",
  ],
};

export function* typedCases() {
  for (const { member, slots, optional = [], write } of SWEPT_MEMBERS) {
    const choices = [
      ...slots,
      ...optional.map((parameter) => ({ type: parameter.type, parameter })),
    ].map(({ type, parameter }) => {
      if (parameter?.values)
        return parameter.values.map((value) => JSON.stringify(value));
      const types = typeof type === "string" ? [type] : type;
      return types.flatMap((t) =>
        t === "any"
          ? VALUE_TYPES.flatMap((value) => examples[value])
          : examples[t],
      );
    });
    function* combine(
      args: string[],
    ): Generator<{ filter: string; arity: number }> {
      if (args.length >= slots.length)
        yield { filter: write(args), arity: args.length };
      if (args.length === choices.length) return;
      for (const expression of choices[args.length]!)
        yield* combine([...args, expression]);
    }
    for (const { filter, arity } of combine([])) {
      if (!("kind" in planFilter(filter))) yield { member, filter, arity };
    }
  }
}
