// How a Query View writes the value of a property as text. The Table, the
// List and Cards layouts, their search, and "Copy to clipboard" and "Export
// CSV…" all read it from here, so each shows and finds the same text. The
// text of a value comes from `@zotlit/item-query`, as the CLI export writes
// it; the label of a property comes from view-properties.
import type { QueryViewValue } from "#desktop/item-query/query-view.ts";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { valueText } from "@zotlit/item-query";
import { itemTypeLabel } from "@zotlit/notes/obsidian/profile-selection/describe.ts";

import { formulaName } from "#core/query-view/query-file.ts";

/** One value as the text of a cell. */
export function cellText(
  property: string,
  value: QueryViewValue | undefined,
): string {
  if (property === "itemType" && typeof value === "string")
    return itemTypeLabel(value);
  if (value !== undefined && isMarkupField(property))
    return valueText(plainMarkup(value));
  return valueText(value);
}

const MARKUP_FIELDS: ReadonlySet<string> = new Set(["text", "comment"]);

const isMarkupField = (property: string): boolean =>
  formulaName(property) === null &&
  MARKUP_FIELDS.has(property.split(".").at(-1)!);

function plainMarkup(value: QueryViewValue): QueryViewValue {
  if (typeof value === "string") return markupToPlainText(value);
  return Array.isArray(value) ? value.map(plainMarkup) : value;
}
