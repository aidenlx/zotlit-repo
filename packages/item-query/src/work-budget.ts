import { Context, Schema } from "effect";

import { regex } from "@zotlit/config/regex";

/**
 * Weighted so that no kind of work takes more CPU time for one unit than `WORK_UNIT_NS`:
 * `work-units.bench.ts` measures each load of `__fixtures__/work-cases.ts`.
 */
export const WORK_UNITS = {
  node: 4,
  /** Each binding of a scope of filter(), map() and reduce(). */
  binding: 8,
  /** Each comparison of two values: ==, contains and unique(). */
  comparison: 6,
  /** Each comparison of two texts in the order of ZotLit Query, which collates them: sort() and <. */
  collation: 16,
  /** Each date or duration that a node makes, compares or reads: the arithmetic of Temporal. */
  date: 150,
  /** Each character outside ASCII that the search fold reads: fold(), icontains and named(). */
  foldedCharacter: 5,
  /** Each word of title(), which calls a function for each. */
  titledWord: 12,
  /** Each match of replace() with a text pattern. */
  replacedText: 8,
  /** Each part that split() makes. */
  splitPart: 2,
  /** Each token of format(). */
  formatToken: 12,
  /** Each name of a list that named() compares with each typed name. */
  namedName: 64,
} as const;

/** The units of one test of `a` and `b` for equality: the characters that it reads, or the arithmetic of a date. */
export function comparisonWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.comparison + (Math.min(a.length, b.length) >>> 4);
  return (
    WORK_UNITS.comparison +
    (isTemporal(a) || isTemporal(b) ? WORK_UNITS.date : 0)
  );
}

/** The units of one comparison of `a` with `b` in the order of ZotLit Query. */
export function orderWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.collation + (Math.min(a.length, b.length) >>> 4);
  return comparisonWork(a, b);
}

/** The units of reading `text` with a native search or compare: one for each 16 characters. */
export function scanWork(text: string): number {
  return text.length >>> 4;
}

const NOT_ASCII = regex("\\P{ASCII}", "u");

/** The units of `searchFold` on `text`: it lowers an ASCII text, and normalizes each other text two times. */
export function foldWork(text: string): number {
  if (text.search(NOT_ASCII) === -1) return text.length >>> 3;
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
  const units = (ms * 1_000_000) / (WORK_UNIT_NS * slowdown);
  const step = 10 ** Math.max(0, Math.floor(Math.log10(units)) - 1);
  return Math.floor(units / step) * step;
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

/** The units of a value that a node makes or reads: its texts, its elements and its dates, at each depth. */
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
