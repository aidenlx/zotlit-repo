import type { FilterValue } from "./filter-values.ts";
import { equals, isList, isQueryRecord, typeOf } from "./filter-values.ts";
import type { CallContext, WorkMeter } from "./work-budget.ts";
import { comparisonWork, keyWork, WORK_UNITS } from "./work-budget.ts";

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

function indexKind(values: Values) {
  const kind = typeOf(values[0] ?? null);
  if (
    kind === "string" ||
    kind === "number" ||
    kind === "boolean" ||
    kind === "record"
  )
    return kind;
  return undefined;
}

function keyOf(value: FilterValue) {
  return isQueryRecord(value) ? value.identity : value;
}

// V8 uses only the length as the hash from 16,384 UTF-16 units onward.
const LONG_KEY = 16_384;
const HASH_BATCH = 256;

function hashString53(key: string, work?: WorkMeter) {
  const { imul } = Math;
  let low = 0x811c9dc5;
  let high = 0x9e3779b9;
  for (let start = 0; start < key.length; start += HASH_BATCH) {
    const end = Math.min(key.length, start + HASH_BATCH);
    work?.charge(Math.ceil((end - start) / 2));
    for (let i = start; i < end; i++) {
      const unit = key.charCodeAt(i);
      low = imul(low ^ unit, 0x01000193);
      high = imul(high + unit, 0x85ebca6b);
      high ^= high >>> 13;
    }
  }
  return (high >>> 11) * 0x1_0000_0000 + (low >>> 0);
}

function keyIndex(work?: WorkMeter) {
  work?.charge(WORK_UNITS.record);
  const keys = new Set<ReturnType<typeof keyOf>>();
  work?.charge(WORK_UNITS.record);
  const long = new Map<number, string[]>();

  function update(value: FilterValue, action: "add" | "delete") {
    const key = keyOf(value);
    if (typeof key !== "string" || key.length < LONG_KEY) {
      const size = keys.size;
      if (action === "delete") {
        work?.charge(keyWork(key));
        return !Number.isNaN(key) && keys.delete(key);
      }
      if (work?.memory && !keys.has(key)) work.memory.charge("entry", 1);
      work?.charge(keyWork(key));
      keys.add(key);
      return keys.size !== size || Number.isNaN(key);
    }

    const hash = hashString53(key, work);
    work?.charge(WORK_UNITS.key);
    const bucket = long.get(hash);
    if (!bucket) {
      if (action === "delete") return false;
      work?.charge(WORK_UNITS.record);
      work?.memory?.charge("record", 1);
      long.set(hash, [key]);
      return true;
    }
    for (let i = 0; i < bucket.length; i++) {
      work?.charge(comparisonWork(key, bucket[i]));
      if (key !== bucket[i]) continue;
      if (action === "add") return false;
      bucket[i] = bucket[bucket.length - 1]!;
      work?.charge(WORK_UNITS.listElement);
      bucket.pop();
      if (bucket.length === 0) {
        work?.charge(WORK_UNITS.key);
        long.delete(hash);
      }
      return true;
    }
    if (action === "delete") return false;
    work?.charge(WORK_UNITS.listElement);
    work?.memory?.charge("slot", 1);
    bucket.push(key);
    return true;
  }
  return { update, empty: () => keys.size === 0 && long.size === 0 };
}

function indexed(
  list: Values,
  { probes, all }: { probes: Values; all: boolean },
  context: CallContext,
) {
  const kind = indexKind(probes);
  if (!kind) return undefined;
  const { update, empty } = keyIndex(context.clock.work);
  for (const value of probes) {
    if (typeOf(value) !== kind) return undefined;
    update(value, "add");
  }
  for (const element of list) {
    if (typeOf(element) !== kind) return undefined;
    if (update(element, "delete") && (!all || empty())) return true;
  }
  return false;
}

export function membership(mode: Membership) {
  return (subject: FilterValue, args: Values, context: CallContext) => {
    const list = subject as Values;
    if (mode !== "one") {
      const match = indexed(
        list,
        { probes: candidates(args), all: mode === "every" },
        context,
      );
      if (match !== undefined) return match;
    }
    return testMembership(mode, args, (value) => {
      context.clock.work?.charge(WORK_UNITS.listElement);
      return list.some((element) => equals(element, value, context));
    });
  };
}

export function unique(
  subject: FilterValue,
  _args: Values,
  context: CallContext,
) {
  const list = subject as Values;
  const kind = indexKind(list);
  const { update } = keyIndex(context.clock.work);
  context.clock.work?.memory?.charge("list", 0);
  const kept: FilterValue[] = [];
  let indexed = kind !== undefined;
  for (const value of list) {
    if (indexed && typeOf(value) === kind) {
      if (!update(value, "add")) continue;
    } else {
      indexed = false;
      if (kept.some((other) => equals(other, value, context))) continue;
    }
    context.clock.work?.charge(WORK_UNITS.listElement);
    context.clock.work?.memory?.charge("slot", 1);
    kept.push(value);
  }
  return kept;
}
