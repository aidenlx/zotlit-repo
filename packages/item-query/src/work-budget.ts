import { isError } from "./filter-error.ts";
import type { FilterValue } from "./filter-values.ts";
import type { MemoryBudget } from "./memory-budget.ts";
import type { QueryClock } from "./query-clock.ts";
import measured from "./text-rates.json" with { type: "json" };

export const WORK_UNITS = {
  node: 4,
  field: 16,
  call: 24,
  binding: 8,
  record: 24,
  recordMember: 48,
  parsePosition: 1024,
  positionUnit: 16,
  comparison: 6,
  collation: 16,
  date: 150,
  parseTemporal: 256,
  surrogate: 6,
  lineEnd: 3,
  listElement: 3,
  titledWord: 12,
  replacedText: 8,
  templateUnit: 1,
  splitPart: 2,
  formatToken: 12,
  key: 6,
  namedCapture: 16,
  namePart: 4,
  listElementText: 3,
} as const;

// V8 scans short needles one candidate at a time. A miss on "Sz" in a run
// of S costs about 6 ns per character, even when the result is empty.
export function literalSearchWork(text: string, needle: string): number {
  if (needle.length < 2 || needle.length > text.length) return 0;
  return needle.length < 7 ? text.length * 2 : Math.ceil(text.length / 4);
}

export function keyWork(key: unknown): number {
  return (
    WORK_UNITS.key + (typeof key === "string" ? Math.ceil(key.length / 4) : 0)
  );
}

export function comparisonWork(a: unknown, b: unknown): number {
  return (
    WORK_UNITS.comparison +
    (typeof a === "string" && typeof b === "string" && a.length === b.length
      ? Math.ceil(a.length / 16)
      : 0) +
    (isTemporal(a) || isTemporal(b) ? WORK_UNITS.date : 0)
  );
}

export function orderWork(a: unknown, b: unknown): number {
  return typeof a === "string" && typeof b === "string"
    ? WORK_UNITS.collation
    : comparisonWork(a, b);
}

export interface WorkPerCodeUnit {
  readonly ascii: number;
  readonly mixed: number;
  readonly other: number;
  readonly search: number;
}

export const TEXT_RATES: ReadonlyMap<string, WorkPerCodeUnit> = new Map(
  Object.entries(measured.rates),
);

const COSTLIEST_RATE: WorkPerCodeUnit = [...TEXT_RATES.values()].reduce(
  (costliest, rate) => ({
    ascii: Math.max(costliest.ascii, rate.ascii),
    mixed: Math.max(costliest.mixed, rate.mixed),
    other: Math.max(costliest.other, rate.other),
    search: Math.max(costliest.search, rate.search),
  }),
  { ascii: 0, mixed: 0, other: 0, search: 0 },
);

export interface CallContext {
  readonly clock: QueryClock;
  readonly chargeRescan: TextCharge;
  readonly setTextRateFromSources?: (...text: string[]) => void;
}
type TextCharge = (...values: readonly FilterValue[]) => void;

export const NO_RESCAN_CHARGE: TextCharge = () => {};

export function chargedCall<Value extends FilterValue>(
  clock: QueryClock,
  {
    rateKey,
    reads,
    searched = [],
  }: {
    readonly rateKey: string;
    readonly reads: readonly FilterValue[];
    readonly searched?: readonly FilterValue[];
  },
  run: (context: CallContext) => Value,
): Value {
  const { work } = clock;
  if (work === undefined) return run({ clock, chargeRescan: NO_RESCAN_CHARGE });
  const rate = TEXT_RATES.get(rateKey) ?? COSTLIEST_RATE;
  work.charge(WORK_UNITS.call);
  const searchArgumentLength =
    rate.search === 0 ? 0 : textLength(searched, work);
  if (searchArgumentLength > 0)
    work.charge(Math.ceil(searchArgumentLength * rate.search));
  const asciiValues = (values: readonly FilterValue[]) =>
    (rate.ascii === rate.mixed && rate.other === 0) ||
    values.every((value, index) => {
      pollScanDeadline(index, work);
      return isAsciiValue(value, work);
    });
  let inputAscii = reads.length > 0 ? asciiValues(reads) : undefined;
  const chargeText = (values: readonly FilterValue[]) => {
    const ascii = inputAscii ?? asciiValues(values);
    const baseRate = ascii ? rate.ascii : rate.mixed;
    const extraPerNonAsciiUnit = ascii ? 0 : rate.other;
    const length = textLength(values, work);
    if (length > 0) work.charge(Math.ceil(length * baseRate));
    const nonAscii =
      extraPerNonAsciiUnit === 0 ? 0 : nonAsciiLength(values, work);
    if (nonAscii > 0) work.charge(Math.ceil(nonAscii * extraPerNonAsciiUnit));
  };
  chargeText(reads);
  const result = run({
    clock,
    chargeRescan: (...values) => chargeText(values),
    setTextRateFromSources(...text) {
      inputAscii = asciiValues(text);
    },
  });
  if (
    isError(result) &&
    (result.fault.code === "invalid-index" ||
      result.fault.code === "argument-out-of-range")
  )
    chargeText([result.fault.found]);
  else if (typeof result === "string") chargeText([result]);
  else if (Array.isArray(result)) chargeText(result);
  return result;
}

function pollScanDeadline(index: number, work: WorkMeter) {
  if (index > 0 && index % 8 === 0) work.charge(0);
}

function textLength(values: readonly FilterValue[], work: WorkMeter): number {
  let length = 0;
  for (let i = 0; i < values.length; i++) {
    pollScanDeadline(i, work);
    const value = values[i]!;
    if (typeof value === "string") length += value.length;
    else if (Array.isArray(value)) {
      work.charge(WORK_UNITS.listElement + value.length);
      length += textLength(value, work);
    }
  }
  return length;
}

function nonAsciiLength(
  values: readonly FilterValue[],
  work: WorkMeter,
): number {
  let length = 0;
  let scanned = 0;
  for (let i = 0; i < values.length; i++) {
    pollScanDeadline(i, work);
    const value = values[i]!;
    if (typeof value === "string") {
      const scan = value.length >>> ASCII_SCAN_SHIFT;
      if (scan >= VALUE_BATCH_UNITS) work.charge(scan);
      for (let at = 0; at < value.length; at++) {
        if (++scanned % 256 === 0) work.charge(0);
        if (value.charCodeAt(at) > 0x7f) length++;
      }
    } else if (Array.isArray(value)) {
      work.charge(WORK_UNITS.listElement);
      length += nonAsciiLength(value, work);
    }
  }
  return length;
}

const ASCII_SCAN_SHIFT = 4;
const VALUE_BATCH_UNITS = 1024;
const ASCII = /^\p{ASCII}*$/u;

function isAsciiValue(value: FilterValue, work: WorkMeter): boolean {
  if (typeof value === "string") {
    if (value.length > 4096) {
      for (let i = 0; i < value.length; i += 4096) {
        work.charge(WORK_UNITS.comparison);
        const chunk = value.slice(i, i + 4096);
        if (!ASCII.test(chunk)) return false;
      }
      return true;
    }
    if (value.length > 32) return ASCII.test(value);
    for (let at = 0; at < value.length; at++)
      if (value.charCodeAt(at) > 0x7f) return false;
    return true;
  }
  if (!Array.isArray(value)) return true;
  work.charge(WORK_UNITS.listElement);
  const elements: readonly FilterValue[] = value;
  for (let i = 0; i < elements.length; i++) {
    pollScanDeadline(i, work);
    const element = elements[i]!;
    if (typeof element === "string") {
      const scan = element.length >>> ASCII_SCAN_SHIFT;
      if (scan >= VALUE_BATCH_UNITS) work.charge(scan);
    }
    if (!isAsciiValue(element, work)) return false;
  }
  return true;
}

export const WORK_UNIT_NS = 14;

export function workLimitFor(ms: number): number {
  return roundDownToTwoDigits((ms * 1_000_000) / WORK_UNIT_NS);
}

export function roundDownToTwoDigits(value: number): number {
  const step =
    10 ** Math.max(0, Math.floor(Math.log10(Math.max(value, 1))) - 1);
  return Math.floor(value / step) * step;
}

export interface WorkMeter {
  readonly memory?: MemoryBudget;
  readonly charge: (units: number) => void;
}

export function workForValueOccurrence(
  value: FilterValue,
  work: WorkMeter,
  depth = 0,
): number {
  if (typeof value === "string") return value.length >>> ASCII_SCAN_SHIFT;
  if (Array.isArray(value)) {
    if (depth > 0) work.memory?.charge("depth", depth);
    const elements: readonly FilterValue[] = value;
    let pendingUnits = 0;
    for (const element of elements) {
      pendingUnits += WORK_UNITS.listElement;
      if (Array.isArray(element) || pendingUnits >= VALUE_BATCH_UNITS) {
        work.charge(pendingUnits);
        pendingUnits = 0;
      }
      pendingUnits += workForValueOccurrence(element, work, depth + 1);
    }
    return pendingUnits;
  }
  if (
    isError(value) &&
    value.fault.code === "unparseable-text" &&
    value.fault.callee !== "number"
  )
    return WORK_UNITS.date;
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
