import type { SearchReading } from "#core/search-input/field.ts";

import type { FilterTree } from "@zotlit/filter-expression";
import { filterGroup, topLevelParts } from "@zotlit/filter-expression";
import { readSearch } from "@zotlit/item-query";
import type {
  FilterFieldKind,
  FilterOperator,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";
import {
  annotationFields,
  filterFields,
  formatFilterRow,
  formatOneAnnotation,
  parseFilterRow,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";

import type { QueryFile, QueryFileDataset } from "./query-file.ts";
import { allViewsDataset, withFilters, withViewSearch } from "./query-file.ts";
import { searchHasWord } from "./view-search.ts";

/** The condition that says the same of the paper, and the one of a group about one annotation. */
const MATCH_KINDS: Partial<
  Record<
    FilterFieldKind,
    { readonly paper: FilterFieldKind; readonly annotation: FilterFieldKind }
  >
> = {
  "match-color": { paper: "annotation-color", annotation: "color" },
  "field:match.color": {
    paper: "annotation-color",
    annotation: "field:color",
  },
  "match-tags": { paper: "tag-line", annotation: "tag-line" },
};

const EXCLUDES: ReadonlySet<FilterOperator> = new Set([
  "is-not",
  "does-not-contain",
  "does-not-contain-any",
]);

const PAPER_OPERATORS: Partial<Record<FilterOperator, FilterOperator>> = {
  is: "contains",
  "is-any-of": "contains-any",
  "is-not": "does-not-contain",
};

/** A condition on the match stops a view whose search has no word (`match-without-search`), so its color or tag becomes one of the paper. A color and the conditions beside it are true of one match, so they become one group about one annotation, as the search writes them with no word. */
function withoutMatch(
  rows: readonly FilterTree[],
  dataset: QueryFileDataset,
): readonly FilterTree[] {
  const fields = filterFields(dataset, { search: true });
  const read = rows.map((tree) => {
    const row = typeof tree === "string" ? parseFilterRow(tree, fields) : null;
    const kinds = row && MATCH_KINDS[row.kind];
    return { tree, match: kinds ? { row, kinds } : null };
  });
  const included = read
    .flatMap(({ match }) => match ?? [])
    .filter(({ row }) => !EXCLUDES.has(row.operator));
  const tags = included.filter(({ row }) => row.kind === "match-tags");
  const colors = included.filter((match) => !tags.includes(match));
  const joint =
    colors.length > 0 && included.length > 1 ? [...colors, ...tags] : [];
  return read.flatMap(({ tree, match }): FilterTree[] => {
    if (!match) return [tree];
    const { row, kinds } = match;
    if (!joint.includes(match)) {
      const operator = PAPER_OPERATORS[row.operator] ?? row.operator;
      return [
        formatFilterRow({ ...row, kind: kinds.paper, operator }, fields) ??
          tree,
      ];
    }
    if (match !== included[0]) return [];
    const inside = annotationFields(dataset);
    return [
      formatOneAnnotation(
        joint.flatMap(
          ({ row, kinds }) =>
            formatFilterRow({ ...row, kind: kinds.annotation }, inside) ?? [],
        ),
      ),
    ];
  });
}

const rowsOf = (filters: FilterTree | undefined): readonly FilterTree[] => {
  if (filters === undefined) return [];
  if (typeof filters === "string") return [filters];
  const [kind, entries] = filterGroup(filters);
  return kind === "and" ? entries : [filters];
};

export function withSearch(
  file: QueryFile,
  place: number,
  text: string,
): QueryFile {
  const { from = "annotations", filters } = file.views[place]!;
  const next = withViewSearch(file, place, text);
  if (searchHasWord(text)) return next;
  const rows = rowsOf(filters);
  const and = withoutMatch(rows, from);
  return and.length === rows.length && and.every((row, at) => row === rows[at])
    ? next
    : withFilters(next, place, { and });
}

export type AcceptedSearch =
  | { readonly _tag: "Written"; readonly file: QueryFile }
  /** The text has a fault, or a condition with no value of the library: a typo saved as a filter can hide every row. */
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
