import type { FoldedText } from "@zotlit/shared/search-fold";
import { isAsciiText, searchFold } from "@zotlit/shared/search-fold";

/**
 * Weighted so that no kind of work takes more CPU time for one unit than `WORK_UNIT_NS`:
 * `work-units.bench.ts` measures each load of `__fixtures__/work-cases.ts`.
 */
export const WORK_UNITS = {
  node: 4,
  binding: 8,
  comparison: 6,
  collation: 16,
  collatedCharacter: 2,
  date: 150,
  foldedCharacter: 5,
  addedCharacter: 2,
  titledWord: 12,
  replacedText: 8,
  splitPart: 2,
  formatToken: 12,
  namedName: 64,
} as const;

export function comparisonWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.comparison + (Math.min(a.length, b.length) >>> 4);
  return (
    WORK_UNITS.comparison +
    (isTemporal(a) || isTemporal(b) ? WORK_UNITS.date : 0)
  );
}

export function orderWork(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string")
    return WORK_UNITS.collation + collationWork(a) + collationWork(b);
  return comparisonWork(a, b);
}

/**
 * ICU reads the run of marks after U+0F71, and after U+0F73, U+0F75 and U+0F81 that hold it, for
 * a contraction that starts with it; U+FDFA and U+FDFB give 18 and 8 letters.
 */
const COLLATED_EXTRA: ReadonlyMap<number, number> = new Map([
  [0xf71, 14],
  [0xf73, 14],
  [0xf75, 14],
  [0xf81, 14],
  [0xfdfa, 4],
  [0xfdfb, 2],
]);
const COLLATED_EXTRA_CHARACTER =
  /[\u{f71}\u{f73}\u{f75}\u{f81}\u{fdfa}\u{fdfb}]/u;

function collationWork(text: string): number {
  if (isAsciiText(text)) return text.length >>> 3;
  let units = text.length * WORK_UNITS.collatedCharacter;
  if (COLLATED_EXTRA_CHARACTER.test(text))
    for (let at = 0; at < text.length; at++)
      units += COLLATED_EXTRA.get(text.charCodeAt(at)) ?? 0;
  return units;
}

export function scanWork(text: string): number {
  return text.length >>> 4;
}

export function chargedFold(
  text: string,
  work: WorkMeter | undefined,
): FoldedText {
  work?.charge(foldWork(text));
  const folded = searchFold(text);
  if (folded.length > text.length)
    work?.charge((folded.length - text.length) * WORK_UNITS.addedCharacter);
  return folded;
}

export function foldWork(text: string): number {
  if (isAsciiText(text)) return text.length >>> 3;
  let outside = 0;
  for (let at = 0; at < text.length; at++)
    if (text.charCodeAt(at) > 0x7f) outside++;
  return text.length + outside * WORK_UNITS.foldedCharacter;
}

/**
 * The most CPU time of one work unit over the kinds of work, in nanoseconds: 14.0 for a regular
 * expression that backtracks in Node, 9.5 for unique() in workerd, on an Apple M6 (12 cores) in
 * December 2026 at a load average of 20 to 33.
 */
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
  readonly charge: (units: number) => void;
}

export function workOfValue(value: unknown): number {
  if (typeof value === "string") return value.length >>> 6;
  if (Array.isArray(value)) {
    let units = value.length;
    for (const element of value) units += workOfValue(element);
    return units;
  }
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
