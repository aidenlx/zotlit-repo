import type { SearchReading } from "#core/search-input/field.ts";
import { Array as Arr } from "effect";

import type { FilterTree } from "@zotlit/filter-expression";
import { filterGroup } from "@zotlit/filter-expression";
import { isCitationKey, readSearch } from "@zotlit/item-query";

import {
  withConditions,
  withMatch,
  withoutMatch,
} from "./annotation-conditions.ts";
import type { QueryFile, QueryFileView } from "./query-file.ts";
import { allViewsDataset, withFilters, withViewSearch } from "./query-file.ts";
import { searchRows } from "./search-rows.ts";
import { searchHasWord } from "./view-search.ts";

const rowsOf = (filters: FilterTree | undefined): readonly FilterTree[] => {
  if (filters === undefined) return [];
  if (typeof filters === "string") return [filters];
  const [kind, entries] = filterGroup(filters);
  return kind === "and" ? entries : [filters];
};

const sameRows = (a: readonly FilterTree[], b: readonly FilterTree[]) =>
  a.length === b.length && a.every((row, at) => row === b[at]);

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
  return sameRows(and, rows) ? next : withFilters(next, place, { and });
}

export type AcceptedSearch =
  | {
      readonly _tag: "Written";
      readonly file: QueryFile;
      /** A typed condition became one with a row of the view or of all views. The two side by side can give other papers. */
      readonly joined: boolean;
    }
  /** The text has a fault, or a condition with no value of the library: a typo saved as a filter can hide every row. */
  | { readonly _tag: "Held" }
  /** The text has a condition, and the engine has not answered the text yet. */
  | { readonly _tag: "Unanswered" };

/** Moves a search text into the view: its words to `search`, and its conditions to `filters`. A text with `cites:` or `citedby:` stays whole in `search`. */
export function acceptSearch(
  file: QueryFile,
  place: number,
  { text, answer }: { text: string; answer: SearchReading | null },
): AcceptedSearch {
  const written = (file: QueryFile, joined = false): AcceptedSearch => ({
    _tag: "Written",
    file,
    joined,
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
  // The filter of a citation holds the papers of today: one that cites the paper later would stay out.
  if (conditions.flat().some(({ key }) => isCitationKey(key)))
    return written(withSearch(file, place, text.trim()));
  const next = withSearch(file, place, rest ?? "");
  const { from = "annotations", filters } = next.views[place]!;
  const rows = rowsOf(filters);
  const shared = from === allViewsDataset(file) ? rowsOf(file.filters) : [];
  const added = Arr.difference(Arr.dedupe(searchRows(filter, from)), rows);
  const together = withConditions(rows, added, {
    dataset: from,
    shared,
    word: rest !== null,
  });
  const and = together.filter(
    (row) => rows.includes(row) || !Arr.contains(shared, row),
  );
  return written(
    sameRows(and, rows) ? next : withFilters(next, place, { and }),
    !sameRows(together, [...rows, ...added]),
  );
}

/** The view that runs for a typed text. When a typed condition joins with a row, it is the view that Enter writes. In each other case the text stays whole in `search`, so that one run gives the answer and the papers. */
export function searchedView(
  file: QueryFile,
  place: number,
  typed: { text: string; answer: SearchReading | null },
): QueryFileView {
  const accepted = acceptSearch(file, place, typed);
  const shown =
    accepted._tag === "Written" && accepted.joined
      ? accepted.file
      : withSearch(file, place, typed.text);
  return shown.views[place]!;
}

/** The text of the search field that the file does not hold yet. */
export interface TypedSearch {
  readonly text: string;
  /** The last text with no fault, which the view runs. */
  readonly runs: string | null;
  /** What the engine read in `runs`, or in an earlier text while `runs` has no answer. */
  readonly answer: SearchReading | null;
  /** The view that runs: see {@link searchedView}. */
  readonly view: QueryFileView;
  /** A person pressed Enter, and the text waits for its answer to be saved. */
  readonly entered: boolean;
}

/** The saved search of a view, as if a person had typed it. The view runs it, so `runs` names the answer that it gets. */
export const savedSearch = (
  view: QueryFileView,
  answer: SearchReading | null,
): TypedSearch => ({
  text: view.search ?? "",
  runs: view.search ?? null,
  answer,
  view,
  entered: false,
});

export const canEnter = (text: string, answers: boolean): boolean =>
  answers || text.trim() === "";

/** `answers` is false when no run will answer the text, because the view has a problem or its last run failed. The view then writes only an empty text. */
export function enterSearch(
  file: QueryFile,
  place: number,
  { typed, answers }: { typed: TypedSearch; answers: boolean },
): { readonly typed: TypedSearch | null; readonly file: QueryFile | null } {
  const accepted = acceptSearch(file, place, typed);
  if (accepted._tag === "Written" && canEnter(typed.text, answers))
    return { typed: null, file: accepted.file };
  const entered = accepted._tag === "Unanswered" && answers;
  return { typed: { ...typed, entered }, file: null };
}

/** Ends the wait after Enter when no answer will come, so that the text counts as unsaved and Escape can drop it. */
export const endWait = (typed: TypedSearch | null): TypedSearch | null =>
  typed?.entered ? { ...typed, entered: false } : typed;

/** A text that waits for its answer stays, because a person already pressed Enter. */
export const dropSearch = (typed: TypedSearch | null): TypedSearch | null =>
  typed?.entered ? typed : null;

export const isUnsaved = (
  typed: TypedSearch | null,
  saved: QueryFileView | null,
): typed is TypedSearch =>
  typed !== null &&
  !typed.entered &&
  typed.text.trim() !== (saved?.search ?? "").trim();
