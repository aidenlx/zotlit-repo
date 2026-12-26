import { regex } from "@zotlit/config/regex";

/** JavaScript reads an ISO date with no time as UTC midnight; a template means the local day. */
const ISO_DAY = regex("^(?<year>\\d{4})-(?<month>\\d{2})(?:-(?<day>\\d{2}))?$");

interface ItemDateLike {
  kind: "date" | "yearMonth" | "year" | "text";
  year: number | null;
  month: number | null;
  day: number | null;
  toString(): string;
}

const ITEM_DATE_KINDS: ReadonlySet<unknown> = new Set([
  "date",
  "yearMonth",
  "year",
  "text",
] satisfies ItemDateLike["kind"][]);

export function isItemDateLike(value: unknown): value is ItemDateLike {
  return (
    typeof value === "object" &&
    value !== null &&
    ITEM_DATE_KINDS.has((value as { kind?: unknown }).kind)
  );
}

export function toLiquidDate(v: unknown): unknown {
  if (v instanceof Temporal.Instant) {
    return new Date(v.epochMilliseconds);
  }
  if (v instanceof Temporal.PlainDate) {
    return localDate(v.year, v.month, v.day);
  }
  if (v instanceof Temporal.PlainYearMonth) {
    return localDate(v.year, v.month, 1);
  }
  if (typeof v === "string") {
    const groups = ISO_DAY.exec(v)?.groups;
    if (groups) {
      return localDate(
        Number(groups.year),
        Number(groups.month),
        Number(groups.day ?? "1"),
      );
    }
  }
  if (isItemDateLike(v)) {
    switch (v.kind) {
      case "date":
        return localDate(v.year!, v.month!, v.day!);
      case "yearMonth":
        return localDate(v.year!, v.month!, 1);
      case "year":
        return localDate(v.year!, 1, 1);
      case "text":
        break;
    }
  }
  return v;
}

function localDate(year: number, month: number, day: number): Date {
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month - 1, day);
  return date;
}
