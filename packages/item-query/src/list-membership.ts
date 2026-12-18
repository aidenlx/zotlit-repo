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

// A calendar date matches both its ancestors and its descendants. Two
// timestamps must agree down to the nanosecond, even on the same local day.
function datePath(date: DateValue, index: number, { clock }: CallContext) {
  clock.work?.charge(WORK_UNITS.date);
  const { first } = dateOnly(date, clock);
  const year = `${index}:${first.year}`;
  if (date.precision === "year") return [year];
  const month = `${year}/${first.month}`;
  if (date.precision === "month") return [year, month];
  const day = `${month}/${first.day}`;
  if (date.precision === "instant")
    return [year, month, day, `${day}@${date.instant.epochNanoseconds}`];
  return [year, month, day];
}

function dateIndex(context: CallContext) {
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  const buckets = new Map<string, Values[]>();
  function add(key: string, dates: Values) {
    let bucket = buckets.get(key);
    if (!bucket) {
      work?.charge(WORK_UNITS.record);
      buckets.set(key, (bucket = []));
    }
    if (dates.length === 1 && bucket.length > 0) return;
    work?.charge(WORK_UNITS.listElement);
    bucket.push(dates);
  }

  return (dates: DateValue[], mode: Mode) => {
    const paths = [];
    let shortest: Values[][] = [];
    let size = Infinity;
    for (let i = 0; i < dates.length; i++) {
      const path = datePath(dates[i]!, i, context);
      work?.charge(WORK_UNITS.listElement);
      paths.push(path);
      if (mode === "add") continue;
      let count = 0;
      const matches = [];
      for (let j = 0; j < path.length; j++) {
        const key = path[j]!;
        const bucket = buckets.get(j === path.length - 1 ? key : `=${key}`);
        if (bucket) {
          count += bucket.length;
          work?.charge(WORK_UNITS.listElement);
          matches.push(bucket);
        }
      }
      if (count < size) {
        shortest = matches;
        size = count;
      }
    }
    // For tuples, check only the smallest set of overlapping dates.
    // equals polls the host at each remaining component.
    if (
      mode !== "add" &&
      size > 0 &&
      (dates.length === 1 ||
        shortest.some((bucket) =>
          bucket.some((other) => equals(other, dates, context)),
        ))
    )
      return true;
    if (mode === "has") return false;
    for (const path of paths) {
      for (const key of path) add(key, dates);
      add(`=${path[path.length - 1]!}`, dates);
    }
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
  dates?: ReturnType<typeof dateIndex>;
}

// Encode type and arity before each value so no text can look like a
// container, and object identities stay intact. Keep dates out of the key:
// overlap is not an equivalence relation.
function descend(
  node: Node,
  value: FilterValue,
  state: { dates: DateValue[]; context: CallContext; insert: boolean },
): Node | undefined {
  const { dates, context, insert } = state;
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  function next(parent: Node, key: unknown) {
    let child = parent.children?.get(key);
    if (!child && insert) {
      child = {};
      work?.charge(WORK_UNITS.record);
      (parent.children ??= new Map()).set(key, child);
    }
    return child;
  }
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
      work?.charge(value.regexp.source.length);
      return branch && next(branch, value.regexp.toString());
    }
  }
}

type Mode = "add" | "has" | "unique";

function memberIndex(context: CallContext) {
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  const scalars = new Set<Scalar>();
  const root: Node = {};
  return (value: FilterValue, mode: Mode): boolean => {
    const insert = mode !== "has";
    work?.charge(WORK_UNITS.comparison);
    if (scalar(value)) {
      if (Number.isNaN(value)) return false;
      const found = scalars.has(value);
      if (insert) {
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
    const visit = (node.dates ??= dateIndex(context));
    return visit(dates, mode);
  };
}

export function membership(mode: Membership) {
  return (subject: FilterValue, args: Values, context: CallContext) => {
    const list = subject as Values;
    if (mode === "one" || list.length <= 8 || candidates(args).length <= 1)
      return testMembership(mode, args, (value) =>
        list.some((element) => equals(element, value, context)),
      );
    const members = memberIndex(context);
    for (const element of list) members(element, "add");
    return testMembership(mode, args, (value) => members(value, "has"));
  };
}

export function unique(
  subject: FilterValue,
  _args: Values,
  context: CallContext,
) {
  const members = memberIndex(context);
  const kept: FilterValue[] = [];
  for (const element of subject as Values) {
    if (members(element, "unique")) continue;
    context.clock.work?.charge(WORK_UNITS.listElement);
    kept.push(element);
  }
  return kept;
}
