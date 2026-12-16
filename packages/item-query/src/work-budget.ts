import { Context, Schema } from "effect";

import { isAsciiText } from "@zotlit/shared/search-fold";

/**
 * Weighted so that no kind of work takes more CPU time for one unit than `WORK_UNIT_NS`:
 * `work-units.bench.ts` measures each load of `__fixtures__/work-cases.ts`.
 */
export const WORK_UNITS = {
  node: 4,
  binding: 8,
  comparison: 6,
  collation: 16,
  date: 150,
  foldedCharacter: 5,
  titledWord: 12,
  replacedText: 8,
  splitPart: 2,
  formatToken: 12,
  namedName: 64,
} as const;

export function comparisonWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.comparison + (Math.min(a.length, b.length) >>> 4);
  return (
    WORK_UNITS.comparison +
    (isTemporal(a) || isTemporal(b) ? WORK_UNITS.date : 0)
  );
}

export function orderWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.collation + (Math.min(a.length, b.length) >>> 4);
  return comparisonWork(a, b);
}

export function scanWork(text: string): number {
  return text.length >>> 4;
}

export function foldWork(text: string): number {
  if (isAsciiText(text)) return text.length >>> 3;
  let outside = 0;
  for (let at = 0; at < text.length; at++)
    if (text.charCodeAt(at) > 0x7f) outside++;
  return text.length + outside * WORK_UNITS.foldedCharacter;
}

/**
 * The most CPU time of one work unit over the kinds of work, in nanoseconds: 14.0 for a regular
 * expression that backtracks in Node, 9.5 for unique() in workerd, on an Apple M6 (12 cores) in
 * December 2026 at a load average of 20 to 33.
 */
export const WORK_UNIT_NS = 14;

/** The work units that the costliest kind of work uses in `ms` of CPU time on a host `slowdown` times slower than the one of `WORK_UNIT_NS`, rounded down to two digits. */
export function workLimitFor(ms: number, slowdown = 1): number {
  return roundDownToTwoDigits((ms * 1_000_000) / (WORK_UNIT_NS * slowdown));
}

export function roundDownToTwoDigits(value: number): number {
  const step =
    10 ** Math.max(0, Math.floor(Math.log10(Math.max(value, 1))) - 1);
  return Math.floor(value / step) * step;
}

export const ItemQueryWorkLimit = Context.Reference<number | undefined>(
  "@zotlit/item-query/ItemQueryWorkLimit",
  { defaultValue: () => undefined },
);

export interface WorkMeter {
  readonly charge: (units: number) => void;
}

/** Thrown out of the evaluator, which has no failure channel, and caught by `consumeQuery`. */
export class WorkLimitReached extends RangeError {
  constructor() {
    super("The query used all its work units");
  }
}

export function workMeter(limit: number): WorkMeter {
  let left = limit;
  return {
    charge: (units) => {
      left -= units;
      if (left < 0) throw new WorkLimitReached();
    },
  };
}

export function workOfValue(value: unknown): number {
  if (typeof value === "string") return value.length >>> 6;
  if (Array.isArray(value)) {
    let units = value.length;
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

export class ItemQueryBudgetExceeded extends Schema.TaggedError<
  ItemQueryBudgetExceeded,
  { readonly brand: unique symbol }
>()("ItemQueryBudgetExceeded", { limit: Schema.Finite }) {
  override get message() {
    return `The query did more work than this host allows: it used all ${this.limit.toLocaleString("en-US")} work units. Each step of an expression uses units, and so does each character that a method reads or writes, each element of a list that it makes or visits, each comparison, each date, and each step of a search of a regular expression.`;
  }
}
