import type { SearchReading } from "#core/search-input/field.ts";

import type { FilterTree } from "@zotlit/filter-expression";
import { filterGroup, topLevelParts } from "@zotlit/filter-expression";
import { readSearch } from "@zotlit/item-query";

import {
  withConditions,
  withMatch,
  withoutMatch,
} from "./annotation-conditions.ts";
import type { QueryFile, QueryFileView } from "./query-file.ts";
import { allViewsDataset, withFilters, withViewSearch } from "./query-file.ts";
import { searchHasWord } from "./view-search.ts";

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
  const { from = "annotations", filters, search } = file.views[place]!;
  const next = withViewSearch(file, place, text);
  const rows = rowsOf(filters);
  const word = searchHasWord(text);
  if (word && searchHasWord(search)) return next;
  const and = word ? withMatch(rows, from) : withoutMatch(rows, from);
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
  const shared = from === allViewsDataset(file) ? rowsOf(file.filters) : [];
  const typed = [...new Set(filter === null ? [] : topLevelParts(filter))];
  const and = withConditions(
    rows,
    typed.filter((row) => !rows.includes(row)),
    { dataset: from, shared, word: rest !== null },
  ).filter((row) => rows.includes(row) || !shared.includes(row));
  return written(
    and.length === rows.length && and.every((row, at) => row === rows[at])
      ? next
      : withFilters(next, place, { and }),
  );
}

/** The text of the search field that the file does not hold yet. */
export interface TypedSearch {
  readonly text: string;
  /** The last text with no fault, which the view runs. */
  readonly runs: string | null;
  /** The saved view with `runs` as its search. Its colors and tags can differ from the file: see {@link withSearch}. */
  readonly view: QueryFileView;
  readonly onAnswer: SearchEnding | null;
}

/** Both save the text. When the file cannot hold it, "accept" keeps it in the field and "close" drops it. A later "accept" does not replace a "close" that waits for its answer. */
export type SearchEnding = "accept" | "close";

export function endSearch(
  file: QueryFile,
  place: number,
  {
    typed,
    answer,
    ending,
  }: { typed: TypedSearch; answer: SearchReading | null; ending: SearchEnding },
): { readonly typed: TypedSearch | null; readonly file: QueryFile | null } {
  const accepted = acceptSearch(file, place, { text: typed.text, answer });
  switch (accepted._tag) {
    case "Written":
      return { typed: null, file: accepted.file };
    case "Unanswered":
      return {
        typed: {
          ...typed,
          onAnswer: typed.onAnswer === "close" ? "close" : ending,
        },
        file: null,
      };
    case "Held":
      return {
        typed: ending === "close" ? null : { ...typed, onAnswer: null },
        file: null,
      };
  }
}

/** A text that waits for its answer stays, because a person already accepted it. */
export const dropSearch = (typed: TypedSearch | null): TypedSearch | null =>
  typed === null || typed.onAnswer === null ? null : typed;
