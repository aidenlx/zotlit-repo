import type { DateValue } from "./filter-dates.ts";
import { dateOnly } from "./filter-dates.ts";
import type { FilterValue } from "./filter-values.ts";
import { equals, isList } from "./filter-values.ts";
import type { CallContext } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

type Values = readonly FilterValue[];
export type Membership = "one" | "some" | "every";

function candidates(args: Values): Values {
  return args.length === 1 && isList(args[0]!) ? args[0] : args;
}

export function testMembership(
  mode: Membership,
  args: Values,
  has: (value: FilterValue) => boolean,
) {
  if (mode === "one") return has(args[0] ?? null);
  const values = candidates(args);
  return mode === "some" ? values.some(has) : values.every(has);
}

type Scalar = null | boolean | number | string;
function scalar(value: FilterValue): value is Scalar {
  return value === null || typeof value !== "object";
}

function datePath(date: DateValue, { clock }: CallContext) {
  clock.work?.charge(WORK_UNITS.date);
  const { first } = dateOnly(date, clock);
  const year = String(first.year);
  if (date.precision === "year") return [year];
  const month = `${year}/${first.month}`;
  if (date.precision === "month") return [year, month];
  const day = `${month}/${first.day}`;
  if (date.precision === "instant")
    return [year, month, day, `${day}@${date.instant.epochNanoseconds}`];
  return [year, month, day];
}

type DatePaths = readonly (readonly string[])[];

interface DateBucket {
  readonly rows: DatePaths[];
  readonly projections: Map<string, { indexed: number; keys: Set<string> }>;
}

function dateOverlapIndex(
  context: CallContext,
  instants: Map<bigint, readonly string[]>,
) {
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  const buckets = new Map<string, DateBucket>();
  function path(date: DateValue) {
    if (date.precision !== "instant") return datePath(date, context);
    const key = date.instant.epochNanoseconds;
    let parts = instants.get(key);
    if (!parts) {
      parts = datePath(date, context);
      work?.charge(WORK_UNITS.record);
      instants.set(key, parts);
    }
    return parts;
  }

  // Date equality compares each pair at the coarser precision. Two
  // different months can both equal a year, so keep both in the index.
  function overlaps(bucket: DateBucket, paths: DatePaths) {
    const sample = bucket.rows[0]!;
    work?.charge(paths.length * WORK_UNITS.listElement);
    const levels = paths.map(
      (parts, i) => Math.min(parts.length, sample[i]!.length) - 1,
    );
    work?.charge(levels.length);
    const precision = levels.join("");
    let projection = bucket.projections.get(precision);
    if (!projection) {
      work?.charge(WORK_UNITS.record);
      projection = { indexed: 0, keys: new Set() };
      work?.charge(WORK_UNITS.record);
      bucket.projections.set(precision, projection);
    }
    function key(row: DatePaths) {
      work?.charge(WORK_UNITS.comparison * row.length);
      return row.map((parts, i) => parts[levels[i]!]).join(",");
    }
    while (projection.indexed < bucket.rows.length) {
      const indexed = key(bucket.rows[projection.indexed++]!);
      work?.charge(WORK_UNITS.listElement);
      projection.keys.add(indexed);
    }
    return projection.keys.has(key(paths));
  }

  return (dates: DateValue[], mode: Mode) => {
    work?.charge(dates.length * WORK_UNITS.listElement);
    const paths = dates.map(path);
    if (mode !== "add") {
      for (const [, bucket] of buckets) {
        if (overlaps(bucket, paths)) return true;
      }
    }
    if (mode === "has") return false;
    work?.charge(paths.length * (WORK_UNITS.listElement + 1));
    const precision = paths.map((parts) => parts.length).join("");
    let bucket = buckets.get(precision);
    if (!bucket) {
      work?.charge(WORK_UNITS.record);
      bucket = { rows: [], projections: new Map() };
      work?.charge(WORK_UNITS.record);
      buckets.set(precision, bucket);
    }
    work?.charge(WORK_UNITS.listElement);
    bucket.rows.push(paths);
    return false;
  };
}

const LIST = Symbol("list");
const DATE = Symbol("date");
const RECORD = Symbol("record");
const DURATION = Symbol("duration");
const REGEXP = Symbol("regexp");

interface Node {
  children?: Map<unknown, Node>;
  present?: boolean;
  dates?: ReturnType<typeof dateOverlapIndex>;
}

function descend(
  node: Node,
  value: FilterValue,
  state: { dates: DateValue[]; context: CallContext; insert: boolean },
): Node | undefined {
  const { dates, context, insert } = state;
  const { work } = context.clock;
  const { chargeRescan } = context;
  work?.charge(WORK_UNITS.listElement);
  function next(parent: Node, key: unknown) {
    let child = parent.children?.get(key);
    if (!child && insert) {
      child = {};
      work?.charge(WORK_UNITS.record);
      (parent.children ??= new Map()).set(key, child);
    }
    return child;
  }
  if (typeof value === "string") chargeRescan(value);
  if (scalar(value)) return Number.isNaN(value) ? undefined : next(node, value);
  if (isList(value)) {
    let branch = next(node, LIST);
    if (branch) branch = next(branch, value.length);
    for (const element of value) {
      if (!branch) return undefined;
      branch = descend(branch, element, state);
    }
    return branch;
  }
  switch (value.type) {
    case "error":
      return undefined;
    case "date":
      work?.charge(WORK_UNITS.listElement);
      dates.push(value);
      return next(node, DATE);
    case "record": {
      const branch = next(node, RECORD);
      return branch && next(branch, value.identity);
    }
    case "duration": {
      const branch = next(node, DURATION);
      work?.charge(WORK_UNITS.date);
      return branch && next(branch, value.duration.toString());
    }
    case "regexp": {
      const branch = next(node, REGEXP);
      const bySource = branch && next(branch, value.regexp.source);
      return bySource && next(bySource, value.regexp.flags);
    }
  }
}

type Mode = "add" | "has" | "unique";

function memberIndex(context: CallContext) {
  const { chargeRescan } = context;
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  const scalars = new Set<Scalar>();
  const root: Node = {};
  work?.charge(WORK_UNITS.record);
  const instants = new Map<bigint, readonly string[]>();
  return (value: FilterValue, mode: Mode): boolean => {
    const insert = mode !== "has";
    if (typeof value === "string") chargeRescan(value);
    work?.charge(WORK_UNITS.comparison);
    if (scalar(value)) {
      if (Number.isNaN(value)) return false;
      const found = scalars.has(value);
      if (insert && !found) {
        work?.charge(WORK_UNITS.listElement);
        scalars.add(value);
      }
      return found;
    }
    const dates: DateValue[] = [];
    const node = descend(root, value, { dates, context, insert });
    if (!node) return false;
    if (dates.length === 0) {
      const found = node.present === true;
      if (insert) node.present = true;
      return found;
    }
    const visit = (node.dates ??= dateOverlapIndex(context, instants));
    return visit(dates, mode);
  };
}

function scanThenIndex(
  size: number,
  context: CallContext,
  mode: "has" | "unique",
) {
  const scan = { remaining: 2 * size };
  const scanning = {
    clock: context.clock,
    chargeRescan: context.chargeRescan,
    scan,
  };
  let members: ReturnType<typeof memberIndex> | undefined;
  let visited = 0;
  return (list: Values, value: FilterValue) => {
    if (scan.remaining > 0) {
      let i = 0;
      for (; i < list.length; i++) {
        if (equals(list[i]!, value, scanning)) break;
      }
      visited = Math.max(visited, Math.min(i + 1, list.length));
      return i < list.length;
    }
    if (!members) {
      members = memberIndex(context);
      if (mode === "unique") visited = list.length;
      for (let i = 0; i < visited; i++) members(list[i]!, "add");
    }
    if (members(value, mode)) return true;
    if (mode === "unique") return false;
    while (visited < list.length) {
      const element = list[visited++]!;
      members(element, "add");
      if (equals(element, value, context)) return true;
    }
    return false;
  };
}

export function membership(mode: Membership) {
  return (subject: FilterValue, args: Values, context: CallContext) => {
    const list = subject as Values;
    const has = scanThenIndex(list.length, context, "has");
    return testMembership(
      mode,
      args,
      (value) => list.length > 0 && has(list, value),
    );
  };
}

export function unique(
  subject: FilterValue,
  _args: Values,
  context: CallContext,
) {
  const list = subject as Values;
  const has = scanThenIndex(list.length, context, "unique");
  const kept: FilterValue[] = [];
  for (const element of list) {
    if (has(kept, element)) continue;
    context.clock.work?.charge(WORK_UNITS.listElement);
    kept.push(element);
  }
  return kept;
}
