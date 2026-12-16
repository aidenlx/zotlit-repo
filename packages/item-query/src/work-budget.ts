import { Context, Schema } from "effect";

/** Weighted so that one unit takes about the same CPU time for each kind of step. */
export const WORK_UNITS = {
  node: 4,
  binding: 3,
  /** sort() compares texts in the ZotLit Query collation. */
  sortComparison: 6,
  uniqueComparison: 1,
} as const;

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

export function workOfValue(value: unknown): number {
  if (typeof value === "string") return value.length >>> 6;
  return Array.isArray(value) ? value.length : 0;
}

export class ItemQueryBudgetExceeded extends Schema.TaggedError<
  ItemQueryBudgetExceeded,
  { readonly brand: unique symbol }
>()("ItemQueryBudgetExceeded", { limit: Schema.Finite }) {
  override get message() {
    return `The query did more work than this host allows: it used all ${this.limit.toLocaleString("en-US")} work units. A unit is about one step of an expression, 64 characters of a text that an expression makes, one element of a list that it makes, one comparison of sort() or unique(), or a share of a character that a regular expression reads.`;
  }
}
