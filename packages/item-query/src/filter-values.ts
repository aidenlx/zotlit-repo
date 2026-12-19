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
  context: CallContext,
): boolean {
  const { clock } = context;
  clock.work?.charge(comparisonWork(a, b));
  if (typeof a === "string") return a === b;
  if (isError(a) || isError(b)) return false;
  if (isQueryRecord(a)) {
    if (!isQueryRecord(b)) return false;
    clock.work?.charge(comparisonWork(a.identity, b.identity));
    return a.identity === b.identity;
  }
  if (isList(a)) {
    return (
      isList(b) &&
      a.length === b.length &&
      a.every((element, index) => equals(element, b[index]!, context))
    );
  }
  if (isDate(a)) {
    if (!isDate(b)) return false;
    return compareDates("==", [a, b], clock);
  }
  if (isDuration(a)) {
    if (!isDuration(b)) return false;
    return durationsEqual(a, b, clock.work);
  }
  if (isRegexp(a)) {
    if (!isRegexp(b)) return false;
    clock.work?.charge(WORK_UNITS.call);
    const left = a.regexp.source;
    const right = b.regexp.source;
    clock.work?.charge(comparisonWork(left, right));
    if (left !== right) return false;
    const flags = a.regexp.flags;
    const other = b.regexp.flags;
    clock.work?.charge(comparisonWork(flags, other));
    return flags === other;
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
    const checkSize = work?.valueLimits?.checkSize;
    checkSize?.(0, source.length + flags.length + 2);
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
  let slots = 0;
  const checkSize = work?.valueLimits?.checkSize;
  function append(
    values: readonly FilterValue[],
    between: string,
    emptyNull: boolean,
  ): boolean {
    length += between.length * Math.max(0, values.length - 1);
    if (length > MAX_TEXT_LENGTH) return false;
    slots +=
      values.length + (between === "" ? 0 : Math.max(0, values.length - 1));
    checkSize?.(slots, length);
    work?.charge(values.length * WORK_UNITS.listElementText);
    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      if (index > 0 && between !== "") parts[parts.length] = between;
      if (isList(value)) {
        slots--;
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
  checkSize?.(0, length);
  work?.charge(length);
  return parts.join("");
}
