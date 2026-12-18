import type { DurationValue } from "./filter-dates.ts";
import type { FilterValue } from "./filter-values.ts";
import { equals, isList, isDate, isDuration, typeOf } from "./filter-values.ts";
import type { Steps } from "./operation-race.ts";
import { race } from "./operation-race.ts";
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

type Result = boolean | Values;
type Mode = Membership | "unique";

function durationKeys({ clock: { work } }: CallContext) {
  work?.charge(WORK_UNITS.record);
  const keys = new Map<object, string>();
  return (value: DurationValue) => {
    let key = keys.get(value);
    if (key === undefined) {
      work?.charge(WORK_UNITS.date);
      key = value.duration.toString();
      work?.charge(WORK_UNITS.listElement);
      keys.set(value, key);
    }
    return key;
  };
}

type Context = CallContext & { duration: ReturnType<typeof durationKeys> };
function* same(
  a: FilterValue,
  b: FilterValue,
  context: Context,
): Steps<boolean> {
  if (!isList(a)) {
    if (typeof a === "object" && isDuration(a) && isDuration(b)) {
      context.clock.work?.charge(WORK_UNITS.comparison);
      return context.duration(a) === context.duration(b);
    }
    return equals(a, b, context);
  }
  context.clock.work?.charge(WORK_UNITS.comparison);
  if (!isList(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    yield 0;
    if (!(yield* same(a[i]!, b[i]!, context))) return false;
  }
  return true;
}

function* scan(
  { list, probes, mode }: Request,
  context: Context,
): Steps<Result> {
  const kept: FilterValue[] = [];
  const source = mode === "unique" ? kept : list;
  for (const value of probes) {
    let hit = false;
    for (const other of source) {
      if (yield* same(other, value, context)) {
        hit = true;
        break;
      }
      yield 0;
    }
    if (mode === "unique") {
      if (!hit) {
        context.clock.work?.charge(WORK_UNITS.listElement);
        kept.push(value);
      }
    } else if (hit !== (mode === "every")) return hit;
    yield 0;
  }
  return mode === "unique" ? kept : mode === "every";
}

const DATE = Symbol("date");
const LIST = Symbol("list");
const RECORD = Symbol("record");
const DURATION = Symbol("duration");
const REGEXP = Symbol("regexp");
const NEVER = Symbol("not equal to itself");

type Cursor = Generator<unknown, void>;
interface Branch {
  children?: Map<unknown, Branch>;
  tail?: Cursor;
}

function* indexed(
  { list, probes, mode }: Request,
  context: Context,
): Steps<Result | undefined> {
  const { work } = context.clock;
  yield WORK_UNITS.record;
  const root: Branch = {};
  work?.charge(WORK_UNITS.record);
  const scalars = new Set<FilterValue>();
  const dates: FilterValue[] = [];
  function* parts(value: FilterValue): Cursor {
    if (typeof value === "string") {
      work?.charge(WORK_UNITS.listElement);
      context.chargeRescan(value);
    }
    if (value === null || typeof value !== "object") {
      yield Number.isNaN(value) ? NEVER : value;
    } else if (isList(value)) {
      yield LIST;
      yield value.length;
      for (const element of value) yield* parts(element);
    } else
      switch (value.type) {
        case "date":
          yield DATE;
          break;
        case "error":
          yield NEVER;
          break;
        case "record":
          yield RECORD;
          yield value.identity;
          break;
        case "regexp":
          yield REGEXP;
          yield value.regexp.source;
          yield value.regexp.flags;
          break;
        case "duration": {
          yield DURATION;
          work?.charge(WORK_UNITS.comparison);
          yield context.duration(value);
        }
      }
  }

  // A leaf holds an unopened suffix. Only a second value with the same
  // prefix can force the next component, even inside a nested tuple.
  function* visit(
    value: FilterValue,
    insert: boolean,
  ): Steps<boolean | undefined> {
    if (value === null || typeof value !== "object") {
      yield (
        (mode === "unique"
          ? WORK_UNITS.comparison + WORK_UNITS.node
          : WORK_UNITS.listElement) +
        (typeof value === "string" ? value.length >>> 4 : 0)
      );
      if (Number.isNaN(value)) return false;
      if (scalars.has(value)) return true;
      if (insert) {
        work?.charge(WORK_UNITS.listElement);
        scalars.add(value);
      }
      return false;
    }
    let node = root;
    const cursor = parts(value);
    for (;;) {
      yield 0;
      work?.charge(WORK_UNITS.comparison);
      const part = cursor.next();
      if (part.done) return true;
      if (
        part.value === DATE &&
        (insert || node.children?.has(DATE) || node.tail)
      )
        return undefined;
      if (part.value === NEVER) return false;
      if (node.tail) {
        const tail = node.tail;
        work?.charge(WORK_UNITS.comparison);
        const next = tail.next();
        if (next.value === DATE) return undefined;
        work?.charge(WORK_UNITS.record);
        node.children = new Map([[next.value, { tail }]]);
        delete node.tail;
      }
      const child = node.children?.get(part.value);
      if (!child) {
        if (insert) {
          work?.charge(WORK_UNITS.listElement);
          node.children ??= new Map();
          work?.charge(WORK_UNITS.listElement);
          node.children.set(part.value, { tail: cursor });
        }
        return false;
      }
      node = child;
    }
  }
  if (mode !== "unique") {
    work?.charge(WORK_UNITS.record);
    const needed = new Set<string>();
    for (const value of probes) {
      yield 0;
      work?.charge(WORK_UNITS.listElement);
      needed.add(typeOf(value));
    }
    for (const value of list) {
      if (!needed.has(typeOf(value))) {
        yield WORK_UNITS.listElement;
        continue;
      }
      if (typeof value === "object" && isDate(value)) {
        yield WORK_UNITS.listElement;
        work?.charge(WORK_UNITS.listElement);
        dates.push(value);
      } else if ((yield* visit(value, true)) === undefined) return undefined;
    }
  }
  const kept: FilterValue[] = [];
  for (const value of probes) {
    let hit;
    if (mode !== "unique" && isDate(value)) {
      hit = false;
      for (const other of dates) {
        yield 0;
        if (equals(other, value, context)) {
          hit = true;
          break;
        }
      }
    } else hit = yield* visit(value, mode === "unique");
    if (hit === undefined) return undefined;
    if (mode === "unique") {
      if (!hit) {
        work?.charge(WORK_UNITS.listElement);
        kept.push(value);
      }
    } else if (hit !== (mode === "every")) return hit;
  }
  return mode === "unique" ? kept : mode === "every";
}

interface Request {
  list: Values;
  probes: Values;
  mode: Mode;
}
function run(request: Request, context: CallContext) {
  context.clock.work?.charge(WORK_UNITS.record);
  const shared = { ...context, duration: durationKeys(context) };
  return race(
    context.clock.work,
    scan(request, shared),
    indexed(request, shared),
  );
}

export function membership(mode: Membership) {
  return (subject: FilterValue, args: Values, context: CallContext) =>
    run(
      {
        list: subject as Values,
        probes: mode === "one" ? args : candidates(args),
        mode,
      },
      context,
    );
}

export function unique(
  subject: FilterValue,
  _args: Values,
  context: CallContext,
) {
  return run(
    { list: subject as Values, probes: subject as Values, mode: "unique" },
    context,
  );
}
