import { UNIT_PHRASE_TOKENS, UNIT_TERMS } from "@zotlit/db/search/limits";
import type { SearchIndexCoverage } from "@zotlit/item-query";
import type { SearchTerm } from "@zotlit/shared/search-string";
import { isUnspaced } from "@zotlit/shared/text-norm";

export type SearchCut =
  | { readonly cause: "terms"; readonly terms: number; readonly limit: number }
  | { readonly cause: "phrase"; readonly limit: number }
  /** A text with no quotes and no spaces, such as a pasted Chinese sentence. */
  | { readonly cause: "run"; readonly limit: number }
  | { readonly cause: "matches" };

type Terms = readonly SearchTerm[];

const isLongRun = ({ text, quoted }: SearchTerm) =>
  !quoted &&
  Array.from(text).filter((char) => isUnspaced(char.codePointAt(0)!)).length >
    UNIT_PHRASE_TOKENS;

const longText = (terms: Terms): SearchCut => ({
  cause:
    terms.some(isLongRun) || !terms.some(({ quoted }) => quoted)
      ? "run"
      : "phrase",
  limit: UNIT_PHRASE_TOKENS,
});

/** Each reason for which the index did not read the whole search, else the cut of its window. */
export function searchCuts(
  {
    cut,
    longPhrase,
    droppedTerms,
  }: Pick<SearchIndexCoverage, "cut" | "longPhrase" | "droppedTerms">,
  terms: Terms,
): readonly SearchCut[] {
  if (!cut) return [];
  const partly: SearchCut[] = [
    ...(droppedTerms
      ? [{ cause: "terms" as const, terms: terms.length, limit: UNIT_TERMS }]
      : []),
    ...(longPhrase ? [longText(terms)] : []),
  ];
  return partly.length > 0 ? partly : [{ cause: "matches" }];
}

/** The cuts to show: a search that the indexes read in part needs fewer words, so its cut windows, which ask for one more, are left out. */
export function shownCuts<Cut extends { readonly cut: SearchCut }>(
  cuts: readonly Cut[],
): readonly Cut[] {
  const partly = cuts.filter(({ cut }) => cut.cause !== "matches");
  return partly.length > 0 ? partly : cuts;
}
