import type { SearchReading } from "#core/search-input/field.ts";

import type { FilterTree } from "@zotlit/filter-expression";
import { filterGroup } from "@zotlit/filter-expression";
import { readSearch } from "@zotlit/item-query";
import type {
  FilterFieldKind,
  FilterOperator,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";
import {
  filterFields,
  formatFilterRow,
  parseFilterRow,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";

import type { QueryFile, QueryFileDataset } from "./query-file.ts";
import { allViewsDataset, withFilters, withViewSearch } from "./query-file.ts";
import { topLevelParts } from "./search-query-file.ts";
import { searchHasWord } from "./view-search.ts";

const PAPER_KINDS: Partial<Record<FilterFieldKind, FilterFieldKind>> = {
  "match-color": "annotation-color",
  "field:match.color": "annotation-color",
  "match-tags": "tag-line",
};

const PAPER_OPERATORS: Partial<Record<FilterOperator, FilterOperator>> = {
  is: "contains",
  "is-any-of": "contains-any",
  "is-not": "does-not-contain",
};

/** The condition as a search with no word writes it: a color or a tag of the match becomes one of the paper. */
function withoutMatch(condition: string, dataset: QueryFileDataset): string {
  const fields = filterFields(dataset, { search: true });
  const row = parseFilterRow(condition, fields);
  const kind = row && PAPER_KINDS[row.kind];
  if (!row || !kind) return condition;
  const operator = PAPER_OPERATORS[row.operator] ?? row.operator;
  return formatFilterRow({ ...row, kind, operator }, fields) ?? condition;
}

const rowsOf = (filters: FilterTree | undefined): readonly FilterTree[] => {
  if (filters === undefined) return [];
  if (typeof filters === "string") return [filters];
  const [kind, entries] = filterGroup(filters);
  return kind === "and" ? entries : [filters];
};

/** The file with this text as the search of the view at the place. */
export function withSearch(
  file: QueryFile,
  place: number,
  text: string,
): QueryFile {
  const { from = "annotations", filters } = file.views[place]!;
  const next = withViewSearch(file, place, text);
  if (searchHasWord(text)) return next;
  const rows = rowsOf(filters);
  const and = rows.map((row) =>
    typeof row === "string" ? withoutMatch(row, from) : row,
  );
  return and.every((row, at) => row === rows[at])
    ? next
    : withFilters(next, place, { and });
}

export type AcceptedSearch =
  | { readonly _tag: "Written"; readonly file: QueryFile }
  /** The text has a fault or a condition whose values the library does not have, so it stays in the field. */
  | { readonly _tag: "Held" }
  /** The text has a condition, and the engine has not answered the text yet. */
  | { readonly _tag: "Unanswered" };

/** Moves a search text into the view: its words to `search`, and each condition to a row of `filters`. */
export function acceptSearch(
  file: QueryFile,
  place: number,
  { text, answer }: { text: string; answer: SearchReading | null },
): AcceptedSearch {
  const written = (file: QueryFile): AcceptedSearch => ({
    _tag: "Written",
    file,
  });
  if (text.trim() === "") return written(withSearch(file, place, ""));
  const read = readSearch(text);
  if ("problem" in read) return { _tag: "Held" };
  if (read.tokens.length === 0)
    return written(withSearch(file, place, text.trim()));
  if (answer?.text !== text) return { _tag: "Unanswered" };
  const { conditions, filter, rest } = answer.search;
  if (
    conditions.some((group) => group.every(({ unknown }) => unknown === true))
  )
    return { _tag: "Held" };
  const next = withSearch(file, place, rest ?? "");
  const { from = "annotations", filters } = next.views[place]!;
  const rows = rowsOf(filters);
  const known = new Set([
    ...rows,
    ...(from === allViewsDataset(file) ? rowsOf(file.filters) : []),
  ]);
  const added = [
    ...new Set(filter === null ? [] : topLevelParts(filter)),
  ].filter((row) => !known.has(row));
  return written(
    added.length === 0
      ? next
      : withFilters(next, place, { and: [...rows, ...added] }),
  );
}
