import { isError } from "./filter-error.ts";
import type { FilterValue } from "./filter-values.ts";
import type { QueryClock } from "./query-clock.ts";
import measured from "./text-rates.json" with { type: "json" };

/**
 * The fixed weights complement the measured text rates.
 * `work-units.bench.ts` measures each load of `__fixtures__/work-cases.ts`. A text that a member
 * reads or writes is charged apart, by `TEXT_RATES`.
 */
export const WORK_UNITS = {
  node: 4,
  call: 24,
  binding: 8,
  comparison: 6,
  collation: 16,
  date: 150,
  titledWord: 12,
  replacedText: 8,
  templateUnit: 2,
  splitPart: 2,
  formatToken: 12,
  namedName: 64,
  namePart: 4,
  listElementText: 3,
} as const;

export function comparisonWork(a: unknown, b: unknown): number {
  return (
    WORK_UNITS.comparison +
    (isTemporal(a) || isTemporal(b) ? WORK_UNITS.date : 0)
  );
}

export function orderWork(a: unknown, b: unknown): number {
  return typeof a === "string" && typeof b === "string"
    ? WORK_UNITS.collation
    : comparisonWork(a, b);
}

/** The work units of one call of a member for each UTF-16 code unit of the texts that it reads and writes. */
export interface TextRate {
  /** Each code unit, when each text that the call reads is ASCII. */
  readonly ascii: number;
  /** Each code unit, when a text that the call reads is not ASCII. */
  readonly mixed: number;
  /** Each code unit above U+007F, on top of `mixed`. */
  readonly other: number;
  /** Each code unit of an argument that the call searches for, such as the text of `icontains`, which holds at most `MAX_SEARCH_TEXT_LENGTH` code units. */
  readonly search: number;
}

/**
 * The text rate of each member of the language, such as `string.lower`, `list.sort`,
 * `function.number` and `operator.<`. The sweep of `work-units.bench.ts` measures each member
 * on texts of each class of characters, at three lengths, in Node and in workerd, and writes the
 * worst rate of each member to `text-rates.json`.
 */
export const TEXT_RATES: ReadonlyMap<string, TextRate> = new Map(
  Object.entries(measured.rates),
);

const COSTLIEST_RATE: TextRate = [...TEXT_RATES.values()].reduce(
  (costliest, rate) => ({
    ascii: Math.max(costliest.ascii, rate.ascii),
    mixed: Math.max(costliest.mixed, rate.mixed),
    other: Math.max(costliest.other, rate.other),
    search: Math.max(costliest.search, rate.search),
  }),
  { ascii: 0, mixed: 0, other: 0, search: 0 },
);

/** Charges the rate of the call for each code unit of the texts of `values`. */
export interface CallContext {
  readonly clock: QueryClock;
  readonly read: TextRead;
}
type TextRead = (...values: readonly FilterValue[]) => void;

export const NO_TEXT_READ: TextRead = () => {};

/**
 * Runs one call of `member` on its operands. It charges `WORK_UNITS.call`, the rate of the member
 * for each code unit of the texts of `searched` and of `reads`, and after the call for each code
 * unit of the texts of the result. A call that reads a text more than once charges each further
 * read with `read`.
 */
export function chargedCall<Value extends FilterValue>(
  clock: QueryClock,
  {
    member,
    reads,
    searched = [],
  }: {
    readonly member: string;
    readonly reads: readonly FilterValue[];
    readonly searched?: readonly FilterValue[];
  },
  run: (context: CallContext) => Value,
): Value {
  const { work } = clock;
  if (work === undefined) return run({ clock, read: NO_TEXT_READ });
  const rate = TEXT_RATES.get(member) ?? COSTLIEST_RATE;
  work.charge(WORK_UNITS.call);
  const searchLength = rate.search === 0 ? 0 : textLength(searched);
  if (searchLength > 0) work.charge(Math.ceil(searchLength * rate.search));
  const ascii = reads.every(isAsciiValue);
  const perUnit = ascii ? rate.ascii : rate.mixed;
  const perOther = ascii ? 0 : rate.other;

  const read: TextRead = (...values) => {
    const length = textLength(values);
    if (length > 0) work.charge(Math.ceil(length * perUnit));
    const other = perOther === 0 ? 0 : otherLength(values);
    if (other > 0) work.charge(Math.ceil(other * perOther));
  };
  read(...reads);
  const result = run({ clock, read });
  if (
    isError(result) &&
    (result.fault.code === "invalid-index" ||
      result.fault.code === "argument-out-of-range")
  )
    read(result.fault.found);
  else read(result);
  return result;
}

function textLength(values: readonly FilterValue[]): number {
  let length = 0;
  for (const value of values)
    if (typeof value === "string") length += value.length;
    else if (Array.isArray(value)) length += textLength(value);
  return length;
}

function otherLength(values: readonly FilterValue[]): number {
  let length = 0;
  for (const value of values)
    if (typeof value === "string") {
      for (let at = 0; at < value.length; at++)
        if (value.charCodeAt(at) > 0x7f) length++;
    } else if (Array.isArray(value)) length += otherLength(value);
  return length;
}

const ASCII = /^\p{ASCII}*$/u;

function isAsciiValue(value: FilterValue): boolean {
  if (typeof value === "string") {
    if (value.length > 32) return ASCII.test(value);
    for (let at = 0; at < value.length; at++)
      if (value.charCodeAt(at) > 0x7f) return false;
    return true;
  }
  return Array.isArray(value) ? value.every(isAsciiValue) : true;
}

/**
 * Target CPU time of one work unit in nanoseconds. The sweep of `work-units.bench.ts` fails when
 * a call in Node or in workerd takes more for each unit that it charges, and `text-rates.json`
 * holds each call of the sweep to `RATE_TARGET` of it.
 */
export const WORK_UNIT_NS = 14;

export function workLimitFor(ms: number): number {
  return roundDownToTwoDigits((ms * 1_000_000) / WORK_UNIT_NS);
}

export function roundDownToTwoDigits(value: number): number {
  const step =
    10 ** Math.max(0, Math.floor(Math.log10(Math.max(value, 1))) - 1);
  return Math.floor(value / step) * step;
}

export interface WorkMeter {
  readonly charge: (units: number) => void;
}

export function workOfValue(value: unknown): number {
  if (typeof value === "string") return value.length >>> 6;
  if (Array.isArray(value)) {
    let units = value.length * 3;
    for (const element of value) units += workOfValue(element);
    return units;
  }
  return isTemporal(value) ? WORK_UNITS.date : 0;
}

function isTemporal(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    (value.type === "date" || value.type === "duration")
  );
}
