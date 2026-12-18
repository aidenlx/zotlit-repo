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

interface Node {
  children?: Map<unknown, Node>;
}

const SCAN = Symbol("date overlap");
const NEVER = Symbol("not equal to itself");
type Key = Scalar | Node | typeof SCAN | typeof NEVER;

function valueKeys({ clock: { work }, chargeRescan }: CallContext) {
  work?.charge(WORK_UNITS.record);
  const memo = new Map<object, Key>();
  const root: Node = {};
  function child(parent: Node, key: unknown) {
    let node = parent.children?.get(key);
    if (!node) {
      node = {};
      work?.charge(WORK_UNITS.record);
      parent.children ??= new Map();
      work?.charge(WORK_UNITS.listElement);
      parent.children.set(key, node);
    }
    return node;
  }

  function key(value: FilterValue): Key {
    if (typeof value === "string") chargeRescan(value);
    if (scalar(value)) return Number.isNaN(value) ? NEVER : value;
    const cached = memo.get(value);
    if (cached !== undefined) return cached;
    const result = structured(value);
    work?.charge(WORK_UNITS.listElement);
    memo.set(value, result);
    return result;
  }

  function structured(value: Exclude<FilterValue, Scalar>): Key {
    if (isList(value)) {
      let node = child(root, value.length);
      for (const element of value) {
        work?.charge(WORK_UNITS.listElement);
        const part = key(element);
        if (part === SCAN || part === NEVER) return part;
        node = child(node, part);
      }
      return node;
    }
    switch (value.type) {
      case "error":
        return NEVER;
      case "date":
        return SCAN;
      case "record":
        return child(child(root, value.type), value.identity);
      case "duration":
        work?.charge(WORK_UNITS.date);
        return child(child(root, value.type), value.duration.toString());
      case "regexp":
        return child(
          child(child(root, value.type), value.regexp.source),
          value.regexp.flags,
        );
    }
  }
  return key;
}

type Mode = "add" | "has" | "unique";

interface Bucket {
  values: FilterValue[];
  indexed: number;
  keys: Set<Key>;
}

function memberIndex(context: CallContext) {
  const { work } = context.clock;
  const { chargeRescan } = context;
  work?.charge(WORK_UNITS.record);
  const scalars = new Set<Scalar>();
  work?.charge(WORK_UNITS.record);
  const buckets = new Map<string | number, Bucket>();
  const key = valueKeys(context);
  return (value: FilterValue, mode: Mode): boolean => {
    work?.charge(WORK_UNITS.comparison);
    if (scalar(value)) {
      if (Number.isNaN(value)) return false;
      if (typeof value === "string") chargeRescan(value);
      if (scalars.has(value)) return true;
      if (mode !== "has") {
        work?.charge(WORK_UNITS.listElement);
        scalars.add(value);
      }
      return false;
    }
    // Delay opening a tuple until a probe has the same length.
    const shape = isList(value) ? value.length : value.type;
    let bucket = buckets.get(shape);
    if (!bucket) {
      if (mode === "has") return false;
      work?.charge(WORK_UNITS.record);
      bucket = { values: [], indexed: 0, keys: new Set() };
      work?.charge(WORK_UNITS.listElement);
      buckets.set(shape, bucket);
    }
    const { values, keys } = bucket;
    if (mode !== "add" && values.length > 0) {
      const probe = key(value);
      if (probe === NEVER) return false;
      if (probe === SCAN) {
        if (values.some((other) => equals(other, value, context))) return true;
      } else {
        while (bucket.indexed < values.length) {
          work?.charge(WORK_UNITS.listElement);
          keys.add(key(values[bucket.indexed++]!));
        }
        if (keys.has(probe)) return true;
      }
    }
    if (mode !== "has") {
      work?.charge(WORK_UNITS.listElement);
      values.push(value);
    }
    return false;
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
