import type { QueryViewValue } from "#worker/item-query/query-view.ts";

import { errorCell, valueText } from "@zotlit/item-query";
import { itemTypeLabel } from "@zotlit/notes/obsidian/profile-selection/describe.ts";
import { isoDateText } from "@zotlit/obsidian-kit/date-text.ts";

import { formulaName } from "#core/query-view/query-file.ts";

export type CellContentModel =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "error";
      readonly code: string;
      readonly message: string;
    }
  | { readonly kind: "list"; readonly entries: readonly CellContentModel[] };

export function isValueList(
  value: QueryViewValue | undefined,
): value is readonly QueryViewValue[] {
  return Array.isArray(value);
}

export function cellText(
  property: string,
  value: QueryViewValue | undefined,
): string {
  if (property === "itemType" && typeof value === "string")
    return itemTypeLabel(value);
  return valueText(value);
}

const TIMESTAMP_FIELDS: ReadonlySet<string> = new Set([
  "accessDate",
  "dateAdded",
  "dateModified",
  "lastRead",
]);

const isTimestampField = (property: string): boolean =>
  formulaName(property) === null &&
  TIMESTAMP_FIELDS.has(property.split(".").at(-1)!);

function withDateText(value: QueryViewValue): QueryViewValue {
  if (typeof value === "string") return isoDateText(value);
  return isValueList(value) ? value.map(withDateText) : value;
}

/** The text of a cell on the screen. `cellText` gives the text of a copy or an export, where a timestamp stays ISO 8601. */
export function shownCellText(
  property: string,
  value: QueryViewValue | undefined,
): string {
  return value !== undefined && isTimestampField(property)
    ? valueText(withDateText(value))
    : cellText(property, value);
}

export function cellContentModel(
  value: QueryViewValue | undefined,
  text: string,
): CellContentModel {
  const error = errorCell(value);
  if (error !== null)
    return {
      kind: "error",
      code: error.code,
      message: error.message,
    };
  if (!isValueList(value) || !holdsError(value)) return { kind: "text", text };
  return {
    kind: "list",
    entries: value
      .filter((entry) => valueText(entry) !== "")
      .map((entry) => cellContentModel(entry, valueText(entry))),
  };
}

export function holdsError(value: QueryViewValue | undefined): boolean {
  return (
    errorCell(value) !== null ||
    (isValueList(value) && value.some((entry) => holdsError(entry)))
  );
}
