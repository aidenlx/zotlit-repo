import type { FunctionParameter } from "#filter-functions.ts";
import type { FilterValueType } from "#filter-values.ts";
import type { QueryClock } from "#query-clock.ts";
import type { TextRate } from "#work-budget.ts";

import { dynamicRegExp } from "@zotlit/config/regex";
import type { BinaryOperator } from "@zotlit/filter-expression";
import { searchFold } from "@zotlit/shared/search-fold";

import type { ItemInput } from "./work-cases.ts";
import { workItem } from "./work-cases.ts";

import { compareStrings } from "#collation.ts";
import { evaluate } from "#filter-evaluate.ts";
import {
  GLOBAL_FUNCTION_NAMES,
  GLOBAL_FUNCTIONS,
  IF_FUNCTION,
  METHOD_ENTRIES,
  PROPERTY_ENTRIES,
} from "#filter-functions.ts";
import { planFilter } from "#filter-plan.ts";
import { MAX_SEARCH_TEXT_LENGTH } from "#text-limit.ts";
import { TEXT_RATES, WORK_UNIT_NS } from "#work-budget.ts";

/** The share of `WORK_UNIT_NS` that the sweep sets each rate to: a later run can measure up to 25 % more and still pass. */
export const RATE_TARGET = 0.8;

export const SWEEP_SIZES = [10_000, 100_000, 1_000_000] as const;

/** The classes of each call, by the rate that they need at the first size, that the sweep runs at each size: this many per class kind. */
const STRONGEST = 2;

/** The units after which one evaluation stops, so that a call of a list of 1,000,000 elements ends. */
const CAP_UNITS = 20_000_000;

const BINARY: Readonly<Record<BinaryOperator, true>> = {
  "||": true,
  "&&": true,
  "==": true,
  "!=": true,
  "<=": true,
  ">=": true,
  "<": true,
  ">": true,
  "+": true,
  "-": true,
  "*": true,
  "/": true,
  "%": true,
};

type SlotType = FunctionParameter["type"] | FilterValueType | "any";

interface Slot {
  readonly type: SlotType;
  readonly parameter?: FunctionParameter;
  /** An expression that the evaluator runs for each element: the member does not read its value. */
  readonly element?: true;
}

/** A member of the language as the sweep calls it: `write` puts the text of each operand in place. */
interface SweptMember {
  readonly member: string;
  readonly slots: readonly Slot[];
  readonly write: (operands: readonly string[]) => string;
}

const parametersOf = (definition: {
  readonly parameters: readonly FunctionParameter[];
  readonly rest?: FunctionParameter;
  readonly scope?: readonly string[];
}): Slot[] =>
  [...definition.parameters, ...(definition.rest ? [definition.rest] : [])].map(
    (parameter, index) => ({
      type: parameter.type,
      parameter,
      ...(definition.scope !== undefined && index === 0 && { element: true }),
    }),
  );

/** Each function, method and property of the registry, and each operator. */
export const SWEPT_MEMBERS: readonly SweptMember[] = [
  ...GLOBAL_FUNCTION_NAMES.map((name) => ({
    member: `function.${name}`,
    slots: parametersOf(
      name === "if" ? IF_FUNCTION : GLOBAL_FUNCTIONS.get(name)!,
    ),
    write: (operands: readonly string[]) => `${name}(${operands.join(", ")})`,
  })),
  ...METHOD_ENTRIES.map(([type, name, definition]) => ({
    member: `${type}.${name}`,
    slots: [{ type }, ...parametersOf(definition)],
    write: ([subject, ...args]: readonly string[]) =>
      `(${subject}).${name}(${args.join(", ")})`,
  })),
  ...PROPERTY_ENTRIES.map(([type, name]) => ({
    member: `${type}.${name}`,
    slots: [{ type }],
    write: ([subject]: readonly string[]) => `(${subject}).${name}`,
  })),
  ...Object.keys(BINARY).map((operator) => ({
    member: `operator.${operator}`,
    slots: [{ type: "any" as const }, { type: "any" as const }],
    write: ([left, right]: readonly string[]) =>
      `(${left}) ${operator} (${right})`,
  })),
  {
    member: "operator.!",
    slots: [{ type: "any" }],
    write: ([operand]) => `!(${operand})`,
  },
  {
    member: "operator.unary -",
    slots: [{ type: "any" }],
    write: ([operand]) => `-(${operand})`,
  },
  {
    member: "operator.[]",
    slots: [{ type: "any" }, { type: ["number", "string"] }],
    write: ([subject, index]) => `(${subject})[${index}]`,
  },
];

/** The operand that holds a long text of the class, in the item that `classItems` builds. */
type LongOperand =
  | "text"
  | "second"
  | "half"
  | "search"
  | "many"
  | "two"
  | "twoAgain";

interface Operand {
  readonly expression: string;
  readonly long?: LongOperand;
}

const LONG: Readonly<Record<LongOperand, Operand>> = {
  text: { expression: "title", long: "text" },
  second: { expression: "abstractNote", long: "second" },
  half: { expression: "abstractNote", long: "half" },
  search: { expression: "extra", long: "search" },
  many: { expression: "creators", long: "many" },
  two: { expression: "tags", long: "two" },
  twoAgain: { expression: "collections", long: "twoAgain" },
};

const SHORT_TEXT: Operand = { expression: '"x"' };

const NOT_FOUND = "\x01";

function operandsOf(slot: Slot): readonly Operand[] {
  const types =
    slot.type === "any"
      ? ["any"]
      : typeof slot.type === "string"
        ? [slot.type]
        : slot.type;
  return types.flatMap((type): readonly Operand[] => {
    switch (type) {
      case "string":
        if (slot.parameter?.search !== undefined)
          return [LONG.search, SHORT_TEXT];
        if (slot.parameter?.values !== undefined)
          return [
            { expression: JSON.stringify(slot.parameter.values.at(-1)) },
            LONG.text,
          ];
        return [LONG.text, SHORT_TEXT];
      case "list":
        return [LONG.many, LONG.two, { expression: '["x"]' }];
      case "any":
        return [LONG.text, LONG.many, LONG.two, SHORT_TEXT];
      case "number":
        return [{ expression: "1" }];
      case "regexp":
        return [{ expression: "/\\x01/g" }, { expression: "/./gu" }];
      case "date":
        return [{ expression: "today()" }];
      case "duration":
        return [{ expression: 'duration("P1D")' }];
      case "boolean":
        return [{ expression: "true" }];
      case "null":
        return [{ expression: "null" }];
      case "error":
        return [{ expression: 'number("x")' }];
      default:
        return [];
    }
  });
}

/**
 * How the second long text differs from the first when a call reads two, or, as "half", the text
 * that equals each element of a list of two texts.
 */
type SecondText = "same" | "case" | "end" | "half";

interface SweepCase {
  readonly member: string;
  readonly variant: string;
  readonly filter: string;
  readonly longs: readonly LongOperand[];
  /** The long operands that the member gets as values, apart from an element expression. */
  readonly read: readonly LongOperand[];
  readonly second?: SecondText;
}

export const caseId = ({ member, variant }: SweepCase): string =>
  `${member} | ${variant}`;

/**
 * The calls of each member: each operand that can hold a long text holds one while the others
 * hold short values; two text operands hold two long texts that are the same, that differ in
 * letter case at the start, and that differ at the end; and two list operands, or a list and a
 * text, hold texts that are equal. A call that takes only literal values, such as a short form,
 * holds short values.
 */
export function sweepCases(members = SWEPT_MEMBERS): readonly SweepCase[] {
  return members.flatMap(({ member, slots, write }) => {
    const choices = slots.map(operandsOf);
    if (choices.some((operands) => operands.length === 0)) return [];
    const shorts = choices.map((operands) =>
      operands.filter((operand) => operand.long === undefined),
    );
    const cases: SweepCase[] = [];
    const add = (picked: readonly Operand[], second?: SecondText) => {
      cases.push({
        member,
        variant:
          picked
            .map((operand) => operand.long ?? operand.expression)
            .join(" ") + (second ? ` ${second}` : ""),
        filter: write(picked.map(({ expression }) => expression)),
        longs: picked.flatMap(({ long }) => (long ? [long] : [])),
        read: picked.flatMap(({ long }, index) =>
          long && !slots[index]!.element ? [long] : [],
        ),
        ...(second && { second }),
      });
    };
    const withShorts = (
      fixed: ReadonlyMap<number, Operand>,
      second?: SecondText,
    ) => {
      const options = choices.map((operands, index) =>
        fixed.has(index)
          ? [fixed.get(index)!]
          : shorts[index]!.length > 0
            ? shorts[index]!
            : [operands[0]!],
      );
      const combine = (at: number, picked: readonly Operand[]) => {
        if (at === options.length) return add(picked, second);
        for (const option of options[at]!) combine(at + 1, [...picked, option]);
      };
      combine(0, []);
    };
    const longSlots = choices.flatMap((operands, index) =>
      operands.some((operand) => operand.long) ? [index] : [],
    );
    if (longSlots.length === 0) withShorts(new Map());
    for (const index of longSlots)
      for (const operand of choices[index]!.filter((option) => option.long))
        withShorts(new Map([[index, operand]]));
    const holding = (operand: Operand) =>
      longSlots.filter((index) => choices[index]!.includes(operand));
    const [text, secondText] = holding(LONG.text);
    if (text !== undefined && secondText !== undefined)
      for (const second of ["same", "case", "end"] as const)
        withShorts(
          new Map([
            [text, LONG.text],
            [secondText, LONG.second],
          ]),
          second,
        );
    const [search] = holding(LONG.search);
    if (text !== undefined && search !== undefined)
      withShorts(
        new Map([
          [text, LONG.text],
          [search, LONG.search],
        ]),
      );
    const [list, secondList] = holding(LONG.two);
    if (list !== undefined && secondList !== undefined)
      withShorts(
        new Map([
          [list, LONG.two],
          [secondList, LONG.twoAgain],
        ]),
      );
    const element = holding(LONG.text).find((index) => index !== list);
    if (list !== undefined && element !== undefined)
      withShorts(
        new Map([
          [list, LONG.two],
          [element, LONG.half],
        ]),
        "half",
      );
    const plans = (candidates: readonly SweepCase[]) =>
      candidates.filter(
        (candidate) => !("kind" in planFilter(candidate.filter)),
      );
    const planned = plans(cases);
    if (planned.length > 0) return planned;
    cases.length = 0;
    withShorts(new Map());
    add(slots.map(() => ({ expression: "1" })));
    return plans(cases);
  });
}

/** A class of characters: a text of the class repeats its units in turn. */
export interface TextClass {
  readonly name: string;
  readonly units: readonly string[];
}

export const isAsciiClass = ({ units }: TextClass): boolean =>
  units.every((unit) => /^\p{ASCII}*$/u.test(unit));

/** A class with at most this share of code units above U+007F sets the mixed rate. */
const SPARSE_SHARE = 1 / 8;

const otherShare = ({ units }: TextClass): number => {
  const text = units.join("");
  return text.replaceAll(/\p{ASCII}/gu, "").length / text.length;
};

const CLASS_KINDS = ["ascii", "sparse", "dense"] as const;

const classKind = (textClass: TextClass): (typeof CLASS_KINDS)[number] =>
  isAsciiClass(textClass)
    ? "ascii"
    : otherShare(textClass) <= SPARSE_SHARE
      ? "sparse"
      : "dense";

function classUnits({ units }: TextClass, length: number): string[] {
  const parts: string[] = [];
  let size = 0;
  for (let at = 0; size < length; at = (at + 1) % units.length) {
    parts.push(units[at]!);
    size += units[at]!.length;
  }
  return parts;
}

function classText(textClass: TextClass, length: number): string {
  const block = textClass.units.join("");
  return block.repeat(Math.ceil(length / block.length)).slice(0, length);
}

/** The longest text of the class that a search argument takes, with a last code unit that no text of a class holds. */
function searchText(textClass: TextClass): string {
  let text = "";
  for (const unit of classUnits(textClass, MAX_SEARCH_TEXT_LENGTH)) {
    const next = text + unit + NOT_FOUND;
    if (
      next.length > MAX_SEARCH_TEXT_LENGTH ||
      searchFold(next).length > MAX_SEARCH_TEXT_LENGTH
    )
      break;
    text += unit;
  }
  return text + NOT_FOUND;
}

/**
 * The items of the calls on one class and one length: each long operand holds a text of the class
 * of that many code units. Each item is built once for the cases that read the same operands.
 */
export function classItems(
  textClass: TextClass,
  length: number,
): (sweepCase: SweepCase) => ReturnType<typeof workItem> {
  const text = () => classText(textClass, length);
  const halves = () => [
    classText(textClass, length >>> 1),
    classText(textClass, length >>> 1),
  ];
  const items = new Map<string, ReturnType<typeof workItem>>();
  const build = ({ longs, second }: SweepCase) => {
    const uses = new Set(longs);
    const [title, abstractNote] =
      second === "case"
        ? [`a${text()}`, `A${text()}`]
        : second === "end"
          ? [`${text()}a`, `${text()}b`]
          : [
              uses.has("text") ? text() : "",
              uses.has("half")
                ? classText(textClass, length >>> 1)
                : uses.has("second")
                  ? text()
                  : "",
            ];
    const input: ItemInput = {
      title,
      abstractNote,
      extra: uses.has("search") ? searchText(textClass) : "",
      creators: uses.has("many") ? (text().match(/[\s\S]{1,64}/g) ?? []) : [],
      tags: uses.has("two") ? halves() : [],
      collections: uses.has("twoAgain") ? halves() : [],
    };
    return workItem(input);
  };
  return (sweepCase) => {
    const key = `${[...sweepCase.longs].toSorted().join()}/${sweepCase.second}`;
    let item = items.get(key);
    if (item === undefined) items.set(key, (item = build(sweepCase)));
    return item;
  };
}

const TEST_NOW = Temporal.Instant.from("2024-07-15T12:00:00Z");

/**
 * A marker exceeds every ordinary charge and every operand length. Multiples of the four
 * markers let the meter recover each count independently of the rates currently installed.
 */
const ASCII_MARK = 2 ** 30;
const MIXED_MARK = 2 ** 30 + 1;
const OTHER_MARK = 2 ** 30 + 2;
const SEARCH_MARK = 2 ** 30 + 3;

const CAPPED = new Error("Sweep evaluation reached its work limit.");

interface TextCount {
  /** The units of the evaluation apart from the text charges of the member. */
  readonly base: number;
  /** The code units that the member charged at its ASCII rate. */
  readonly asciiText: number;
  /** The code units that the member charged at its mixed rate. */
  readonly mixedText: number;
  /** The code units above U+007F that the member charged at its other rate. */
  readonly otherText: number;
  /** The code units that the member charged at its search rate. */
  readonly searchText: number;
  /** Whether the evaluation stopped at `CAP_UNITS` before its end. */
  readonly capped: boolean;
}

export interface SweepRow extends TextCount {
  readonly member: string;
  readonly variant: string;
  readonly className: string;
  readonly size: number;
  /** CPU or wall time of one evaluation, in nanoseconds. */
  readonly ns: number;
}

/**
 * Runs `body` with an evaluation of the case on the item that counts the text charges of the member
 * apart from its other units.
 */
function withCount<Result>(
  sweepCase: SweepCase,
  item: ReturnType<typeof workItem>,
  body: (once: () => void, count: () => TextCount) => Result,
): Result {
  const plan = planFilter(sweepCase.filter);
  if ("kind" in plan)
    throw new Error(`${sweepCase.filter}: the plan fails with ${plan.kind}`);
  const rates = TEXT_RATES as Map<string, TextRate>;
  const committed = rates.get(sweepCase.member);
  const tally = {
    base: 0,
    asciiText: 0,
    mixedText: 0,
    otherText: 0,
    searchText: 0,
    capped: false,
  };

  const clock: QueryClock = {
    now: TEST_NOW,
    timeZone: "Europe/Berlin",
    work: {
      charge: (charged) => {
        if (charged < ASCII_MARK) tally.base += charged;
        else if (charged % MIXED_MARK === 0)
          tally.mixedText += charged / MIXED_MARK;
        else if (charged % OTHER_MARK === 0)
          tally.otherText += charged / OTHER_MARK;
        else if (charged % SEARCH_MARK === 0)
          tally.searchText += charged / SEARCH_MARK;
        else tally.asciiText += charged / ASCII_MARK;
        if (tally.base > CAP_UNITS) throw CAPPED;
      },
    },
  };
  const once = () => {
    tally.base = 0;
    tally.asciiText = 0;
    tally.mixedText = 0;
    tally.otherText = 0;
    tally.searchText = 0;
    tally.capped = false;
    try {
      evaluate(plan.root, item, clock);
    } catch (error) {
      if (error !== CAPPED) throw error;
      tally.capped = true;
    }
  };
  rates.set(sweepCase.member, {
    ascii: ASCII_MARK,
    mixed: MIXED_MARK,
    other: OTHER_MARK,
    search: SEARCH_MARK,
  });
  try {
    return body(once, () => ({ ...tally }));
  } finally {
    if (committed) rates.set(sweepCase.member, committed);
    else rates.delete(sweepCase.member);
  }
}

/** The units that the case charges on the item. */
export const countText = (
  sweepCase: SweepCase,
  item: ReturnType<typeof workItem>,
): TextCount =>
  withCount(sweepCase, item, (once, count) => {
    once();
    return count();
  });

interface Timing {
  /** The time of the host, in nanoseconds. */
  readonly now: () => number;
  /** The time that each run repeats the evaluation for. */
  readonly minNs: number;
  readonly runs: number;
}

/** The best time of one evaluation over the runs, with the units that it charged. */
function measureCase(
  sweepCase: SweepCase,
  item: ReturnType<typeof workItem>,
  { now, minNs, runs }: Timing,
): TextCount & { readonly ns: number } {
  return withCount(sweepCase, item, (once, count) => {
    once();
    const counted = count();
    let reps = 1;
    let best = Infinity;
    for (let run = 0; run < runs; run++)
      for (;;) {
        const start = now();
        for (let rep = 0; rep < reps; rep++) once();
        const spent = now() - start;
        if (spent >= minNs || reps >= 1 << 16) {
          best = Math.min(best, spent / reps);
          break;
        }
        reps =
          spent <= 0
            ? reps * 16
            : Math.min(reps * 16, Math.ceil((reps * minNs * 1.25) / spent));
      }
    return { ...counted, ns: best };
  });
}

export interface ClassRequest {
  readonly textClass: TextClass;
  readonly size: number;
  /** The ids of the cases, from `caseId`. */
  readonly cases: readonly string[];
  readonly precise: boolean;
}

export interface HostTiming {
  readonly coarse: Timing;
  readonly precise: Timing;
}

const CASES = new Map(
  sweepCases().map((sweepCase) => [caseId(sweepCase), sweepCase]),
);

/** Measures the cases of the request on texts of its class and size. */
export function measureClass(
  { textClass, size, cases, precise }: ClassRequest,
  timing: HostTiming,
): SweepRow[] {
  const itemOf = classItems(textClass, size);
  return cases.map((id) => {
    const sweepCase = CASES.get(id);
    if (sweepCase === undefined) throw new Error(`No sweep case ${id}`);
    return {
      member: sweepCase.member,
      variant: sweepCase.variant,
      className: textClass.name,
      size,
      ...measureCase(
        sweepCase,
        itemOf(sweepCase),
        precise ? timing.precise : timing.coarse,
      ),
    };
  });
}

const textOf = (row: TextCount) => row.asciiText + row.mixedText;

/** The units of the row above its other units, at `RATE_TARGET` of `WORK_UNIT_NS` for each unit. */
const excess = (row: SweepRow) =>
  row.ns / (WORK_UNIT_NS * RATE_TARGET) - row.base;

/** How far the row is above its units: the rate that it needs, below 0 when its other units cover it, or its time for each unit when it reads no text. */
const strength = (row: SweepRow) => {
  const text = textOf(row) + row.searchText;
  return text > 0 ? excess(row) / text : row.ns / Math.max(1, row.base);
};

/**
 * Runs each case on each class at the first size with the coarse timing, then the strongest classes
 * of each case at each size with the precise timing, and gives the precise rows.
 */
export async function runSweep(
  classes: readonly TextClass[],
  measure: (request: ClassRequest) => Promise<readonly SweepRow[]>,
  {
    only,
    log = () => {},
  }: {
    /** Runs only the cases whose id holds this text. */
    readonly only?: string;
    readonly log?: (line: string) => void;
  } = {},
): Promise<SweepRow[]> {
  const cases = [...CASES.values()].filter(
    (sweepCase) => only === undefined || caseId(sweepCase).includes(only),
  );
  const textual = cases.filter((sweepCase) => sweepCase.longs.length > 0);
  const coarse: SweepRow[] = [];
  for (const [index, textClass] of classes.entries()) {
    coarse.push(
      ...(await measure({
        textClass,
        size: SWEEP_SIZES[0],
        cases: textual.map(caseId),
        precise: false,
      })),
    );
    log(`coarse ${index + 1}/${classes.length} ${textClass.name}`);
  }
  const kinds = new Map(
    classes.map((textClass) => [textClass.name, classKind(textClass)]),
  );
  const chosen = new Map<string, Set<string>>();
  const needles = textual.filter(
    ({ longs }) => longs.includes("text") && longs.includes("search"),
  );
  if (needles.length > 0) chosen.set("ascii a", new Set(needles.map(caseId)));
  const byCase = Map.groupBy(coarse, (row) => `${row.member} | ${row.variant}`);
  for (const [id, rows] of byCase)
    for (const kind of CLASS_KINDS)
      for (const row of rows
        .filter((candidate) => kinds.get(candidate.className) === kind)
        .toSorted((a, b) => strength(b) - strength(a))
        .slice(0, STRONGEST)) {
        const ids = chosen.get(row.className) ?? new Set();
        chosen.set(row.className, ids.add(id));
      }
  const rows: SweepRow[] = [];
  if (cases.length > textual.length)
    rows.push(
      ...(await measure({
        textClass: classes[0]!,
        size: SWEEP_SIZES[0],
        cases: cases
          .filter((sweepCase) => sweepCase.longs.length === 0)
          .map(caseId),
        precise: true,
      })),
    );
  let done = 0;
  for (const [className, ids] of chosen) {
    const textClass = classes.find(({ name }) => name === className)!;
    for (const size of SWEEP_SIZES)
      rows.push(
        ...(await measure({ textClass, size, cases: [...ids], precise: true })),
      );
    log(`precise ${++done}/${chosen.size} ${className}`);
  }
  return rows;
}

interface WorstRow extends Omit<TextCount, "capped"> {
  readonly row: string;
  readonly host: string;
  readonly ns: number;
}

type RateKind = keyof TextRate;

export interface RateTable {
  readonly rates: Readonly<Record<string, TextRate>>;
  readonly worst: Readonly<
    Record<string, Readonly<Partial<Record<RateKind | "peak", WorstRow>>>>
  >;
}

const ceilTo = (value: number, step: number) => Math.ceil(value / step) * step;

/** A row sets the rates of the texts that its member reads and writes when they are this many times its searched texts; the search rate takes the time of each other row beyond those rates. */
const MAIN_TEXT_SHARE = 16;

export const rowName = (row: SweepRow): string =>
  [row.member, row.variant, row.className, row.size].join(" | ");

/**
 * The rate of each member, from the rows whose texts are `MAIN_TEXT_SHARE` times their searched
 * texts: for ASCII texts the highest rate that a row of an ASCII class needs, and for other texts
 * first the highest rate that a row of a class with at most `SPARSE_SHARE` of code units above
 * U+007F needs, then the highest rate that each row needs for its code units above U+007F beside
 * that charge. Then the search rate: the highest rate that a row needs for its searched texts
 * beside the charge of its other texts. Each rate is rounded up to a multiple of 0.01.
 */
export function solveRates(
  rows: readonly (SweepRow & { readonly host: string })[],
): RateTable {
  const need: Record<string, Record<RateKind, number>> = {};
  const worst: Record<
    string,
    Partial<Record<RateKind | "peak", WorstRow>>
  > = {};
  for (const { member } of SWEPT_MEMBERS)
    need[member] = { ascii: 0, mixed: 0, other: 0, search: 0 };
  const consider = (
    row: SweepRow & { readonly host: string },
    kind: RateKind,
    rate: number,
  ) => {
    const needs = need[row.member]!;
    if (worst[row.member]?.[kind] !== undefined && rate <= needs[kind]) return;
    needs[kind] = Math.max(0, rate);
    (worst[row.member] ??= {})[kind] = {
      row: rowName(row),
      host: row.host,
      ns: row.ns,
      base: row.base,
      asciiText: row.asciiText,
      mixedText: row.mixedText,
      otherText: row.otherText,
      searchText: row.searchText,
    };
  };
  const main = rows.filter((row) => {
    const text = textOf(row);
    return text > 0 && text >= MAIN_TEXT_SHARE * row.searchText;
  });
  for (const row of main) {
    if (row.asciiText > 0) consider(row, "ascii", excess(row) / textOf(row));
    if (row.mixedText > 0 && row.otherText <= SPARSE_SHARE * row.mixedText)
      consider(row, "mixed", excess(row) / textOf(row));
  }
  const rate = (needs: Record<RateKind, number>, kind: RateKind) =>
    Math.max(
      kind === "other" ? 0 : 0.01,
      +ceilTo(needs[kind], 0.01).toFixed(2),
    );
  for (const row of main)
    if (row.otherText > 0)
      consider(
        row,
        "other",
        (excess(row) -
          row.asciiText * rate(need[row.member]!, "ascii") -
          row.mixedText * rate(need[row.member]!, "mixed")) /
          row.otherText,
      );
  const rates: Record<string, TextRate> = {};
  for (const [member, needs] of Object.entries(need))
    rates[member] = {
      ascii: rate(needs, "ascii"),
      mixed: rate(needs, "mixed"),
      other: rate(needs, "other"),
      search: 0,
    };
  for (const row of rows)
    if (row.searchText > 0)
      consider(
        row,
        "search",
        (excess(row) - chargedUnits({ ...row, base: 0 }, rates[row.member])) /
          row.searchText,
      );
  for (const [member, needs] of Object.entries(need))
    rates[member] = { ...rates[member]!, search: rate(needs, "search") };
  for (const row of rows) {
    const current = worst[row.member]?.peak;
    const units = (value: Omit<TextCount, "capped">) =>
      Math.max(1, chargedUnits(value, rates[row.member]));
    if (!current || row.ns / units(row) > current.ns / units(current)) {
      const { host, ns, base, asciiText, mixedText, otherText, searchText } =
        row;
      (worst[row.member] ??= {}).peak = {
        row: rowName(row),
        host,
        ns,
        base,
        asciiText,
        mixedText,
        otherText,
        searchText,
      };
    }
  }
  return { rates, worst };
}

/** The units that the row charges at the rates. */
export const chargedUnits = (
  row: Omit<TextCount, "capped">,
  rate: TextRate | undefined,
): number =>
  row.base +
  row.asciiText * (rate?.ascii ?? 0) +
  row.mixedText * (rate?.mixed ?? 0) +
  row.otherText * (rate?.other ?? 0) +
  row.searchText * (rate?.search ?? 0);

/** The rows that take more than `RATE_TARGET` of `WORK_UNIT_NS` for each unit that they charge at the rates, the slowest first. */
export function slowRows<Row extends SweepRow>(
  rows: readonly Row[],
  rates: Readonly<Record<string, TextRate>>,
): (Row & { readonly nsPerUnit: number })[] {
  return rows
    .map((row) => ({
      ...row,
      nsPerUnit: row.ns / Math.max(1, chargedUnits(row, rates[row.member])),
    }))
    .filter(({ nsPerUnit }) => nsPerUnit > WORK_UNIT_NS * RATE_TARGET)
    .toSorted((a, b) => b.nsPerUnit - a.nsPerUnit);
}

/** Two small classes, one ASCII, whose counts `text-rates.json` keeps for each case. */
export const COUNT_CLASSES: readonly TextClass[] = [
  { name: "ascii", units: ["a", "b", "a", "B", " "] },
  { name: "latin", units: ["é", "b", "é", "É", " "] },
];

export const COUNT_SIZE = 1000;

/** The text counts of each case on `COUNT_CLASSES`: the code units charged at the ASCII, the mixed, the other and the search rate on each class in turn. */
export function caseCounts(): Record<string, readonly number[]> {
  const items = COUNT_CLASSES.map((textClass) =>
    classItems(textClass, COUNT_SIZE),
  );
  return Object.fromEntries(
    [...CASES.values()].map((sweepCase) => [
      caseId(sweepCase),
      items.flatMap((itemOf) => {
        const { asciiText, mixedText, otherText, searchText } = countText(
          sweepCase,
          itemOf(sweepCase),
        );
        return [asciiText, mixedText, otherText, searchText];
      }),
    ]),
  );
}

/** The code units of the long operands that the case reads, on the item of `classItems`. */
export function readLength(sweepCase: SweepCase, size: number): number {
  const lengths: Readonly<Record<LongOperand, number>> = {
    text:
      size +
      (sweepCase.second === "case" || sweepCase.second === "end" ? 1 : 0),
    second:
      size +
      (sweepCase.second === "case" || sweepCase.second === "end" ? 1 : 0),
    half: size >>> 1,
    search: 0,
    many: size,
    two: 2 * (size >>> 1),
    twoAgain: 2 * (size >>> 1),
  };
  return sweepCase.read.reduce((sum, long) => sum + lengths[long], 0);
}

const GENERAL_CATEGORIES = [
  "Cn",
  "Co",
  "Lo",
  "So",
  "Ll",
  "Lu",
  "Mn",
  "Sm",
  "No",
  "Nd",
  "Mc",
  "Po",
  "Lm",
  "Nl",
  "Sk",
  "Ps",
  "Pe",
  "Cf",
  "Pd",
  "Sc",
  "Me",
  "Pi",
  "Pf",
  "Lt",
  "Pc",
  "Zs",
  "Cc",
  "Cs",
  "Zl",
  "Zp",
] as const;

/** The long names of the values of the Script property, Unicode 17. A name that the host does not know is left out. */
const SCRIPTS = [
  "Adlam",
  "Ahom",
  "Anatolian_Hieroglyphs",
  "Arabic",
  "Armenian",
  "Avestan",
  "Balinese",
  "Bamum",
  "Bassa_Vah",
  "Batak",
  "Bengali",
  "Beria_Erfe",
  "Bhaiksuki",
  "Bopomofo",
  "Brahmi",
  "Braille",
  "Buginese",
  "Buhid",
  "Canadian_Aboriginal",
  "Carian",
  "Caucasian_Albanian",
  "Chakma",
  "Cham",
  "Cherokee",
  "Chisoi",
  "Chorasmian",
  "Common",
  "Coptic",
  "Cuneiform",
  "Cypriot",
  "Cypro_Minoan",
  "Cyrillic",
  "Deseret",
  "Devanagari",
  "Dives_Akuru",
  "Dogra",
  "Duployan",
  "Egyptian_Hieroglyphs",
  "Elbasan",
  "Elymaic",
  "Ethiopic",
  "Garay",
  "Georgian",
  "Glagolitic",
  "Gothic",
  "Grantha",
  "Greek",
  "Gujarati",
  "Gunjala_Gondi",
  "Gurmukhi",
  "Gurung_Khema",
  "Han",
  "Hangul",
  "Hanifi_Rohingya",
  "Hanunoo",
  "Hatran",
  "Hebrew",
  "Hiragana",
  "Imperial_Aramaic",
  "Inherited",
  "Inscriptional_Pahlavi",
  "Inscriptional_Parthian",
  "Javanese",
  "Kaithi",
  "Kannada",
  "Katakana",
  "Kawi",
  "Kayah_Li",
  "Kharoshthi",
  "Khitan_Small_Script",
  "Khmer",
  "Khojki",
  "Khudawadi",
  "Kirat_Rai",
  "Lao",
  "Latin",
  "Lepcha",
  "Limbu",
  "Linear_A",
  "Linear_B",
  "Lisu",
  "Lycian",
  "Lydian",
  "Mahajani",
  "Makasar",
  "Malayalam",
  "Mandaic",
  "Manichaean",
  "Marchen",
  "Masaram_Gondi",
  "Medefaidrin",
  "Meetei_Mayek",
  "Mende_Kikakui",
  "Meroitic_Cursive",
  "Meroitic_Hieroglyphs",
  "Miao",
  "Modi",
  "Mongolian",
  "Mro",
  "Multani",
  "Myanmar",
  "Nabataean",
  "Nag_Mundari",
  "Nandinagari",
  "New_Tai_Lue",
  "Newa",
  "Nko",
  "Nushu",
  "Nyiakeng_Puachue_Hmong",
  "Ogham",
  "Ol_Chiki",
  "Ol_Onal",
  "Old_Hungarian",
  "Old_Italic",
  "Old_North_Arabian",
  "Old_Permic",
  "Old_Persian",
  "Old_Sogdian",
  "Old_South_Arabian",
  "Old_Turkic",
  "Old_Uyghur",
  "Oriya",
  "Osage",
  "Osmanya",
  "Pahawh_Hmong",
  "Palmyrene",
  "Pau_Cin_Hau",
  "Phags_Pa",
  "Phoenician",
  "Psalter_Pahlavi",
  "Rejang",
  "Runic",
  "Samaritan",
  "Saurashtra",
  "Sharada",
  "Shavian",
  "Siddham",
  "Sidetic",
  "SignWriting",
  "Sinhala",
  "Sogdian",
  "Sora_Sompeng",
  "Soyombo",
  "Sundanese",
  "Sunuwar",
  "Syloti_Nagri",
  "Syriac",
  "Tagalog",
  "Tagbanwa",
  "Tai_Le",
  "Tai_Tham",
  "Tai_Viet",
  "Tai_Yo",
  "Takri",
  "Tamil",
  "Tangsa",
  "Tangut",
  "Telugu",
  "Thaana",
  "Thai",
  "Tibetan",
  "Tifinagh",
  "Tirhuta",
  "Todhri",
  "Tolong_Siki",
  "Toto",
  "Tulu_Tigalari",
  "Ugaritic",
  "Vai",
  "Vithkuqi",
  "Wancho",
  "Warang_Citi",
  "Yezidi",
  "Yi",
  "Zanabazar_Square",
] as const;

const MAX_UNITS = 4096;

function spread<T>(items: readonly T[], count = MAX_UNITS): T[] {
  if (items.length <= count) return [...items];
  return Array.from(
    { length: count },
    (_, at) => items[Math.floor((at * items.length) / count)]!,
  );
}

const character = (codePoint: number) => String.fromCodePoint(codePoint);

const hex = (codePoint: number) =>
  `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

const ZWJ = character(0x200d);

/** A combining grapheme joiner between two code points blocks a contraction and a reordering of the collator. */
const CGJ = character(0x34f);

/** The code points of large blocks of one kind, which the scans read only one in 64 of. */
const isBulk = (codePoint: number) =>
  (codePoint >= 0x3400 && codePoint <= 0x9fff) ||
  (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
  (codePoint >= 0xe000 && codePoint <= 0xf8ff) ||
  (codePoint >= 0x17000 && codePoint <= 0x18cff) ||
  codePoint >= 0x20000;

/**
 * The classes of characters from the Unicode properties of the host: each general category, split
 * into its ASCII and its other code points; the cased letters of each script; the code points whose
 * case mapping gives more code points; the pairs that the collator joins or reorders; runs of
 * marks; the code points of each major category above U+FFFF; and emoji sequences.
 */
const ASCII_UNITS = Array.from({ length: 128 }, (_, at) => character(at));

/** Code points that each sparse class puts after each 128 ASCII code units: common ones and the slowest ones of the sweeps. */
const SPARSE_CODE_POINTS = [
  0xe9, 0x130, 0x2013, 0x4e2d, 0x20dd, 0xf73, 0x2057, 0xfdfa, 0x1f600,
];

function propertyClasses(): TextClass[] {
  const tests = GENERAL_CATEGORIES.map(
    (category) =>
      [
        category,
        dynamicRegExp(
          "Unicode general category from the sweep",
          `^\\p{gc=${category}}$`,
          "u",
        ),
      ] as const,
  );
  const byCategory = new Map<string, number[]>(
    GENERAL_CATEGORIES.map((category) => [category, []]),
  );
  const cased: number[] = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
    const text = character(codePoint);
    for (const [category, test] of tests)
      if (test.test(text)) {
        byCategory.get(category)!.push(codePoint);
        break;
      }
    if (text.toLowerCase() !== text || text.toUpperCase() !== text)
      cased.push(codePoint);
  }
  const classes: TextClass[] = [];
  const add = (name: string, codePoints: readonly number[]) => {
    if (codePoints.length > 0)
      classes.push({ name, units: spread(codePoints).map(character) });
  };
  for (const [category, codePoints] of byCategory) {
    add(
      `ascii ${category}`,
      codePoints.filter((codePoint) => codePoint < 0x80),
    );
    add(
      `gc ${category}`,
      codePoints.filter((codePoint) => codePoint >= 0x80),
    );
  }
  classes.push(
    { name: "ascii a", units: ["a"] },
    { name: "ascii words", units: ["ab ", "cd "] },
    { name: "ascii backtick", units: [character(0x60)] },
    { name: "ascii all", units: ASCII_UNITS },
  );
  for (const script of SCRIPTS) {
    let test: RegExp;
    try {
      test = dynamicRegExp(
        "Unicode script from the sweep",
        `^\\p{Script=${script}}$`,
        "u",
      );
    } catch {
      continue;
    }
    add(
      `cased ${script}`,
      cased.filter((codePoint) => test.test(character(codePoint))),
    );
  }
  add(
    "case expands",
    cased.filter((codePoint) => {
      const text = character(codePoint);
      return (
        Array.from(text.toLowerCase()).length > 1 ||
        Array.from(text.toUpperCase()).length > 1
      );
    }),
  );
  for (const codePoint of [
    0x130, 0x390, 0xfb00, 0x1e9e, 0x3a3, 0x421, 0xf71, 0xf73, 0xf75, 0xf81,
    0xfdfa,
  ])
    classes.push(codePointClass(codePoint));
  for (const codePoint of SPARSE_CODE_POINTS)
    classes.push({
      name: `sparse ${codePointClass(codePoint).name}`,
      units: [...ASCII_UNITS, character(codePoint)],
    });
  for (const category of ["Mn", "Mc", "Me"]) {
    const sample = spread(byCategory.get(category)!.map(character), 1024);
    classes.push({
      name: `mark runs ${category}`,
      units: Array.from(
        { length: 64 },
        (_, at) =>
          `a${Array.from(
            { length: 60 },
            (_, offset) => sample[(at * 16 + offset) % sample.length]!,
          ).join("")}`,
      ),
    });
  }
  for (const major of ["L", "M", "N", "P", "S"])
    add(
      `astral ${major}`,
      GENERAL_CATEGORIES.filter((category) =>
        category.startsWith(major),
      ).flatMap((category) =>
        byCategory.get(category)!.filter((codePoint) => codePoint > 0xffff),
      ),
    );
  const sequence = (...codePoints: number[]) =>
    String.fromCodePoint(...codePoints);
  classes.push(
    {
      name: "emoji sequences",
      units: [
        [0x1f468, 0x1f469, 0x1f467, 0x1f466].map(character).join(ZWJ),
        sequence(0x1f1fa, 0x1f1f8),
        sequence(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f),
        sequence(0x31, 0xfe0f, 0x20e3),
        sequence(0x1f44d, 0x1f3fd),
        sequence(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb),
      ],
    },
    {
      name: "ZWJ chain",
      units: [Array.from({ length: 40 }, () => character(0x1f600)).join(ZWJ)],
    },
  );
  const assigned = new Set(
    [...byCategory]
      .filter(([category]) => !["Cn", "Co", "Cs"].includes(category))
      .flatMap(([, codePoints]) => codePoints)
      .filter((codePoint) => !isBulk(codePoint)),
  );
  const pairs: string[] = [];
  for (const first of assigned) {
    const block = first & ~0x7f;
    const followers = [
      first,
      ...Array.from({ length: 0x70 }, (_, at) => 0x300 + at),
      ...Array.from({ length: 0x80 }, (_, at) => block + at),
    ];
    for (const second of followers) {
      if (second !== first && !assigned.has(second)) continue;
      const joined = character(first) + character(second);
      if (
        compareStrings(joined, character(first) + CGJ + character(second)) !== 0
      )
        pairs.push(joined);
    }
  }
  classes.push({ name: "collator pairs", units: spread(pairs) });
  const starters = new Set(pairs.map((pair) => pair.codePointAt(0)!));
  add("collator starters", [...starters]);
  return classes;
}

/** Native text calls of the members whose time depends most on the code point that they read. */
const NATIVES: Readonly<Record<string, (text: string) => unknown>> = {
  lower: (text) => text.toLowerCase(),
  upper: (text) => text.toUpperCase(),
  fold: (text) => searchFold(text),
  collate: (text) => compareStrings(`a${text}`, `A${text}`),
  reverse: (text) => Array.from(text).reverse().join(""),
  normalize: (text) => text.normalize("NFKD").normalize("NFC"),
};

/**
 * Times each native call on a run of each assigned code point, one in 64 of the large blocks, and
 * gives the code points with the highest time for each code unit, top of them for each call.
 */
function costliestCodePoints(
  now: () => number,
  top: number,
  length = 2048,
): ReadonlyMap<string, readonly number[]> {
  const unassigned = /^[\p{Cn}\p{Cs}]$/u;
  const times = new Map<string, [number, number][]>(
    Object.keys(NATIVES).map((native) => [native, []]),
  );
  for (let codePoint = 0x80; codePoint <= 0x10ffff; codePoint++) {
    if (isBulk(codePoint) && codePoint % 64 !== 0) continue;
    const unit = character(codePoint);
    if (unassigned.test(unit)) continue;
    const text = unit.repeat(Math.max(1, Math.floor(length / unit.length)));
    for (const [native, call] of Object.entries(NATIVES)) {
      let best = Infinity;
      for (let run = 0; run < 2; run++) {
        const start = now();
        call(text);
        best = Math.min(best, now() - start);
      }
      times.get(native)!.push([codePoint, best / text.length]);
    }
  }
  return new Map(
    [...times].map(([native, rows]) => [
      native,
      rows
        .toSorted((a, b) => b[1] - a[1])
        .slice(0, top)
        .map(([codePoint]) => codePoint),
    ]),
  );
}

const codePointClass = (codePoint: number): TextClass => ({
  name: hex(codePoint),
  units: [character(codePoint)],
});

/** The classes of `propertyClasses`, and a class of each code point that `costliestCodePoints` finds, `top` for each native call. */
export function sweepClasses(now: () => number, top = 4): TextClass[] {
  const classes = propertyClasses();
  const names = new Set(classes.map(({ name }) => name));
  for (const codePoints of costliestCodePoints(now, top).values())
    for (const codePoint of codePoints) {
      const textClass = codePointClass(codePoint);
      if (names.has(textClass.name)) continue;
      names.add(textClass.name);
      classes.push(textClass);
    }
  return classes;
}

/** The rates that the code charges, from `text-rates.json`. */
export const committedRates = (): Record<string, TextRate> =>
  Object.fromEntries(TEXT_RATES);
