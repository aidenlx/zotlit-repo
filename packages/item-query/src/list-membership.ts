import type { FilterValue } from "./filter-values.ts";
import { equals, isList, isQueryRecord, typeOf } from "./filter-values.ts";
import type { CallContext } from "./work-budget.ts";
import { keyWork, WORK_UNITS } from "./work-budget.ts";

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

function indexed(
  list: Values,
  { probes, all }: { probes: Values; all: boolean },
  context: CallContext,
) {
  const kind = indexKind(probes);
  if (!kind) return undefined;
  context.clock.work?.charge(WORK_UNITS.record);
  const missing = new Set<ReturnType<typeof keyOf>>();
  for (const value of probes) {
    if (typeOf(value) !== kind) return undefined;
    const key = keyOf(value);
    context.clock.work?.charge(keyWork(key));
    missing.add(key);
  }
  for (const element of list) {
    if (typeOf(element) !== kind) return undefined;
    const key = keyOf(element);
    context.clock.work?.charge(keyWork(key));
    const found = !Number.isNaN(key) && missing.delete(key);
    if (found && (!all || missing.size === 0)) return true;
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
  context.clock.work?.charge(WORK_UNITS.record);
  const keys = new Set<ReturnType<typeof keyOf>>();
  const kept: FilterValue[] = [];
  let indexed = kind !== undefined;
  for (const value of list) {
    if (indexed && typeOf(value) === kind) {
      const key = keyOf(value);
      const size = keys.size;
      context.clock.work?.charge(keyWork(key));
      keys.add(key);
      if (keys.size === size && !Number.isNaN(key)) continue;
    } else {
      indexed = false;
      if (kept.some((other) => equals(other, value, context))) continue;
    }
    context.clock.work?.charge(WORK_UNITS.listElement);
    kept.push(value);
  }
  return kept;
}
