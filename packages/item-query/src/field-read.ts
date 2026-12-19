import { compareStrings } from "./collation.ts";
import { timestamp } from "./filter-dates.ts";
import type { WorkMeter } from "./work-budget.ts";
import { TEXT_RATES, WORK_UNITS } from "./work-budget.ts";

export function scanDate(value: number | null, work?: WorkMeter) {
  if (value === null) return null;
  work?.memory?.charge("temporal", 1);
  work?.charge(WORK_UNITS.date);
  return timestamp(Temporal.Instant.fromEpochMilliseconds(value));
}

export function sortedField(
  values: readonly string[],
  work?: WorkMeter,
): string[] {
  if (!work) return values.toSorted(compareStrings);
  work.memory?.charge("list", 2 * values.length);
  work.charge(values.length * WORK_UNITS.listElement);
  const rate = TEXT_RATES.get("list.sort")!;
  return values.toSorted((a, b) => {
    const length = a.length + b.length;
    work.charge(WORK_UNITS.collation + length);
    if (/\P{ASCII}/u.test(a) || /\P{ASCII}/u.test(b))
      work.charge(Math.ceil(rate.other * length));
    return compareStrings(a, b);
  });
}
