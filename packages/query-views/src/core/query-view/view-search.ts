import { searchFold } from "@zotlit/shared/search-fold";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

const WORD = /[\p{Alphabetic}\p{N}]/u;

export const SEARCH_COLUMNS = ["matches", "matchCount"] as const;
export type SearchColumn = (typeof SEARCH_COLUMNS)[number];

export const isSearchColumn = (path: string): path is SearchColumn =>
  (SEARCH_COLUMNS as readonly string[]).includes(path);

export function searchHasWord(search: string | undefined): boolean {
  return (
    search !== undefined &&
    parseSearch(search, SEARCH_KEYS)
      .terms.flat()
      .some((term) => !term.excluded && WORD.test(searchFold(term.text)))
  );
}
