import type { CslItemData } from "@zotlit/db";

type DateParts = readonly (readonly unknown[])[];

function dateParts(value: object): DateParts | undefined {
  if (!("date-parts" in value)) return;
  const parts = value["date-parts"];
  return Array.isArray(parts) && parts.every(Array.isArray) ? parts : undefined;
}

function isYearZero(year: unknown): boolean {
  return year === 0 || (typeof year === "string" && /^0+$/.test(year));
}

function citeprocYears(item: CslItemData): CslItemData {
  let result = item;
  for (const [field, value] of Object.entries(item)) {
    if (typeof value !== "object" || value === null) continue;
    const parts = dateParts(value);
    if (!parts?.some(([year]) => isYearZero(year))) continue;
    const years = parts.map(([year, ...rest]) => [
      Number(year) <= 0 ? Number(year) - 1 : year,
      ...rest,
    ]);
    result = { ...result, [field]: { ...value, "date-parts": years } };
  }
  return result;
}

export function citeprocItemsJson(items: readonly CslItemData[]): string {
  return JSON.stringify(items.map(citeprocYears));
}

export function needsDirectCslDates(item: CslItemData): boolean {
  return Object.values(item).some((value) => {
    if (typeof value !== "object" || value === null) return false;
    return (
      "literal" in value ||
      dateParts(value)?.some(
        ([year]) => isYearZero(year) || Number(year) === -1,
      )
    );
  });
}
