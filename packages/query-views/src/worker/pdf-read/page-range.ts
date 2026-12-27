import { regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

/** Indexes from `first` on and below `end`, of pages or of outline entries. */
export interface PlaceRange {
  readonly first: number;
  readonly end: number;
}

export interface RangeFault {
  readonly fault: "form" | "order" | "not-found";
  /** The part of the argument that the fault is about. */
  readonly asked: string;
}

const PLACES = regex(
  "^(?<from>[1-9]\\d{0,8})(?:\\s*(?<dash>[-–—])\\s*(?<to>[1-9]\\d{0,8})?)?$",
  "u",
);

/** Reads "7", "7-9" and "7-" as places that count from 1. */
export function placeRange(
  text: string,
  count: number,
): PlaceRange | RangeFault {
  const found = PLACES.exec(text.trim())?.groups;
  if (!found) return { fault: "form", asked: text };
  const from = Number(found.from);
  if (from > count) return { fault: "not-found", asked: found.from };
  if (found.dash === undefined) return { first: from - 1, end: from };
  if (found.to === undefined) return { first: from - 1, end: count };
  const to = Number(found.to);
  if (to < from) return { fault: "order", asked: text };
  return { first: from - 1, end: Math.min(to, count) };
}

/**
 * Ends the range of pages in `continue`. The reader has the page before the
 * range, and with it the rest of a paragraph that goes on there. A part of the
 * range and not an argument: each MCP server lists the arguments of its tools.
 */
export const UNREAD = ",unread";

const DASH = /[-–—]+/gu;
const LABEL_NUMBER = regex("^(?<prefix>\\D*)(?<number>\\d+)$", "u");

function isAfterLast(
  label: string,
  labels: readonly (string | null)[],
): boolean {
  const asked = LABEL_NUMBER.exec(label)?.groups;
  if (!asked) return false;
  return labels.every((other) => {
    const known = LABEL_NUMBER.exec(other ?? "")?.groups;
    return (
      known?.prefix !== asked.prefix ||
      Number(known.number) < Number(asked.number)
    );
  });
}

/**
 * Reads "702", "702-705" and "702-" as page labels. A label can have a dash of
 * its own, such as "A-1", so each dash is tried as the one between two labels.
 */
export function pageLabelRange(
  text: string,
  pageLabels: readonly (string | null)[],
): PlaceRange | RangeFault {
  const labels: (string | null)[] = pageLabels.map(
    (label) => label && searchFold(label),
  );
  const asked = searchFold(text.trim());
  const only = labels.indexOf(asked);
  if (only !== -1) return { first: only, end: only + 1 };
  for (const { 0: dash, index } of asked.matchAll(DASH)) {
    const first = labels.indexOf(asked.slice(0, index).trim());
    if (first === -1) continue;
    const to = asked.slice(index + dash.length).trim();
    if (to === "") return { first, end: labels.length };
    const last = labels.indexOf(to, first);
    if (last !== -1) return { first, end: last + 1 };
    if (labels.includes(to)) return { fault: "order", asked: text };
    return isAfterLast(to, labels)
      ? { first, end: labels.length }
      : { fault: "not-found", asked: to };
  }
  return { fault: "not-found", asked: text };
}
