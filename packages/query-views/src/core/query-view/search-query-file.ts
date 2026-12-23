import { topLevelParts } from "@zotlit/filter-expression";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import type { QueryDataset } from "@zotlit/item-query";

import type { QueryFileDataset } from "./query-file.ts";
import { NEW_QUERY_FILE_LIMIT, serializeQueryFile } from "./query-file.ts";

const SEARCH_VIEWS: Readonly<
  Record<
    QueryFileDataset,
    { readonly type: string; readonly engine: QueryDataset }
  >
> = {
  items: { type: "table", engine: ITEMS },
  attachments: { type: "list", engine: ATTACHMENTS },
  annotations: { type: "annotations", engine: ANNOTATIONS },
};

export interface SearchQueryFile {
  readonly from: QueryFileDataset;
  readonly name: string;
  /** The words of the search: `rest` of the answer. */
  readonly search: string | null;
  /** The Filter Expression of the conditions: `filter` of the answer. */
  readonly filter: string | null;
}

export function searchQueryFileText({
  from,
  name,
  search,
  filter,
}: SearchQueryFile): string {
  const { type, engine } = SEARCH_VIEWS[from];
  const parts = filter === null ? [] : topLevelParts(filter);
  return serializeQueryFile({
    views: [
      {
        type,
        name,
        from,
        ...(search !== null && search.trim() !== "" && { search }),
        ...(parts.length > 0 && { filters: { and: parts } }),
        order: [...engine.defaultFields, "matches"],
        limit: NEW_QUERY_FILE_LIMIT,
        problems: [],
        source: {},
      },
    ],
    problems: [],
    source: {},
  });
}
