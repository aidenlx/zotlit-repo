import { UNIT_PHRASE_TOKENS, UNIT_TERMS } from "@zotlit/db/search/limits";
import type { SearchIndexCoverage } from "@zotlit/item-query";

export type SearchCut =
  | { readonly cause: "terms"; readonly terms: number; readonly limit: number }
  | { readonly cause: "phrase"; readonly limit: number }
  | { readonly cause: "matches" };

export function searchCut(
  { cut, longPhrase }: Pick<SearchIndexCoverage, "cut" | "longPhrase">,
  terms: number,
): SearchCut | null {
  if (!cut) return null;
  if (terms > UNIT_TERMS) return { cause: "terms", terms, limit: UNIT_TERMS };
  return longPhrase === true
    ? { cause: "phrase", limit: UNIT_PHRASE_TOKENS }
    : { cause: "matches" };
}
