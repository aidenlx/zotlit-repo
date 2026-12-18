import { compareStrings } from "./collation.ts";
import type {
  DateComparison,
  DateValue,
  DurationValue,
} from "./filter-dates.ts";
import { compareDates, dateText, durationsEqual } from "./filter-dates.ts";
import type { ErrorValue } from "./filter-error.ts";
import { errorValue, isError, renderEvaluationFault } from "./filter-error.ts";
import type { QueryClock } from "./query-clock.ts";
import { MAX_TEXT_LENGTH, textTooLong } from "./text-limit.ts";
import type { CallContext, WorkMeter } from "./work-budget.ts";
import { comparisonWork, orderWork, WORK_UNITS } from "./work-budget.ts";

export type FilterValue =
  | null
  | boolean
  | number
  | string
  | readonly FilterValue[]
  | DateValue
  | DurationValue
  | RegexpValue
  | RecordValue
  | ErrorValue;

export interface RecordValue {
  readonly type: "record";
  readonly identity: string | object;
  readonly read: (name: string, work?: WorkMeter) => FilterValue;
}

export interface RegexpValue {
  readonly type: "regexp";
  readonly regexp: RegExp;
}

export type FilterValueType =
  | "null"
  | "boolean"
  | "number"
  | "string"
  | "list"
  | "date"
  | "duration"
  | "regexp"
  | "record"
  | "error";

export function typeOf(value: FilterValue): FilterValueType {
  if (value === null) return "null";
  if (isList(value)) return "list";
  if (typeof value === "object") return value.type;
  return typeof value as "boolean" | "number" | "string";
}

export function isQueryRecord(value: FilterValue): value is RecordValue {
  return typeOf(value) === "record";
}

export function isDate(value: FilterValue): value is DateValue {
  return typeOf(value) === "date";
}

export function isDuration(value: FilterValue): value is DurationValue {
  return typeOf(value) === "duration";
}

export function isList(value: FilterValue): value is readonly FilterValue[] {
  return Array.isArray(value);
}

export function isRegexp(value: FilterValue): value is RegexpValue {
  return typeOf(value) === "regexp";
}

export function truthy(value: FilterValue): boolean {
  if (value === null || isError(value)) return false;
  if (isList(value)) return value.length > 0;
  if (isDuration(value)) return !value.duration.blank;
  return Boolean(value);
}

export function equals(
  a: FilterValue,
  b: FilterValue,
  context: CallContext & { scan?: { remaining: number } },
): boolean {
  if (context.scan) context.scan.remaining--;
  const { clock, chargeRescan } = context;
  clock.work?.charge(comparisonWork(a, b));
  if (typeof a === "string" && typeof b === "string") {
    if (a.length === b.length) chargeRescan(a);
    return a === b;
  }
  if (isError(a) || isError(b)) return false;
  if (isQueryRecord(a)) return isQueryRecord(b) && a.identity === b.identity;
  if (isList(a)) {
    return (
      isList(b) &&
      a.length === b.length &&
      a.every((element, index) => equals(element, b[index]!, context))
    );
  }
  if (isDate(a)) {
    if (!isDate(b)) return false;
    // Calendar overlap is not transitive, including inside a tuple.
    if (context.scan) context.scan.remaining = Infinity;
    return compareDates("==", [a, b], clock);
  }
  if (isDuration(a)) {
    if (!isDuration(b)) return false;
    if (context.scan) context.scan.remaining -= WORK_UNITS.date;
    return durationsEqual(a, b, clock.work);
  }
  if (isRegexp(a)) {
    return (
      isRegexp(b) &&
      a.regexp.source === b.regexp.source &&
      a.regexp.flags === b.regexp.flags
    );
  }
  return a === b;
}

export function compare(
  operator: Exclude<DateComparison, "==" | "!=">,
  [a, b]: readonly [FilterValue, FilterValue],
  clock: QueryClock,
): boolean | null | ErrorValue {
  clock.work?.charge(orderWork(a, b));
  if (isDate(a) && isDate(b)) return compareDates(operator, [a, b], clock);
  if (a === null || b === null) return null;
  const ordered = order(a, b);
  if (ordered === null) {
    return errorValue({
      code: "wrong-operand-type",
      operator,
      found: [typeOf(a), typeOf(b)],
    });
  }
  if (operator === "<") return ordered < 0;
  if (operator === "<=") return ordered <= 0;
  return operator === ">" ? ordered > 0 : ordered >= 0;
}

function order(a: FilterValue, b: FilterValue): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") {
    return compareStrings(a, b);
  }
  return null;
}

export function errorValueText(message: string): string {
  return `Error: ${message}`;
}

function scalarText(
  value: Exclude<FilterValue, readonly FilterValue[]>,
  work: WorkMeter | undefined,
): string {
  if (value === null) return "null";
  if (isError(value))
    return errorValueText(renderEvaluationFault(value.fault, work));
  if (isDate(value)) return dateText(value, work);
  if (isDuration(value)) {
    work?.charge(WORK_UNITS.date);
    return value.duration.toString();
  }
  if (isRegexp(value)) {
    const { source, flags } = value.regexp;
    work?.charge(source.length + flags.length + 2);
    return `/${source}/${flags}`;
  }
  if (isQueryRecord(value)) {
    work?.charge(WORK_UNITS.node);
    const key = value.read("indexedKey", work);
    return typeof key === "string" ? key : "null";
  }
  return String(value);
}

export function toText(
  value: FilterValue,
  work: WorkMeter | undefined,
): string | ErrorValue {
  return isList(value)
    ? joinText(value, { separator: ", ", callee: "toString" }, work)
    : scalarText(value, work);
}

export function joinText(
  list: readonly FilterValue[],
  {
    separator,
    callee,
  }: { readonly separator: string; readonly callee: "join" | "toString" | "+" },
  work: WorkMeter | undefined,
): string | ErrorValue {
  const parts: string[] = [];
  let length = 0;
  function append(
    values: readonly FilterValue[],
    between: string,
    emptyNull: boolean,
  ): boolean {
    length += between.length * Math.max(0, values.length - 1);
    if (length > MAX_TEXT_LENGTH) return false;
    work?.charge(values.length * WORK_UNITS.listElementText);
    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      if (index > 0 && between !== "") parts[parts.length] = between;
      if (isList(value)) {
        if (!append(value, ", ", false)) return false;
      } else if (value !== null || !emptyNull) {
        const text = scalarText(value, work);
        length += text.length;
        if (length > MAX_TEXT_LENGTH) return false;
        parts[parts.length] = text;
      }
    }
    return true;
  }
  if (!append(list, separator, callee !== "toString"))
    return textTooLong(callee, callee === "+" ? 1 : 0);
  work?.charge(length);
  return parts.join("");
}
