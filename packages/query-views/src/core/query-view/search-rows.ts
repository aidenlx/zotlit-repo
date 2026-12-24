import type { FilterTree } from "@zotlit/filter-expression";
import { topLevelParts } from "@zotlit/filter-expression";
import {
  filterFields,
  splitOrIntoRowTexts,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";

import type { QueryFileDataset } from "./query-file.ts";

/** The rows of the conditions of a search, from the `filter` of its answer. An "or" of one field that no one row holds becomes a group, so that the Filter popover shows its rows and not code. */
export function searchRows(
  filter: string | null,
  dataset: QueryFileDataset,
): readonly FilterTree[] {
  if (filter === null) return [];
  const fields = filterFields(dataset, { search: true });
  return topLevelParts(filter).map((part) => {
    const or = splitOrIntoRowTexts(part, fields);
    return or === null ? part : { or };
  });
}
