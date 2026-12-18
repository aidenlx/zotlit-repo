import { indexAdvice } from "@zotlit/item-query";
import type { ItemQueryError } from "@zotlit/item-query";

import type { WordSearch } from "./advice.ts";
import { line, quote, describe, engineReply } from "./render.ts";
import { INDEXED_SEARCH, CONDITIONS_SEARCH } from "./search-guide.ts";
import type { SearchWarningCode } from "./search-warnings.ts";
import {
  SEARCH_WARNING_HINTS,
  CONDITION_HINTS,
  searchWarnings,
  conditionWarnings,
} from "./search-warnings.ts";
export type { WordSearch } from "./advice.ts";

interface SearchHelp {
  readonly section: string;
  readonly limit: string;
  readonly group: string;
  readonly exportMatches: string;
  readonly hints: Record<SearchWarningCode, string>;
  readonly warnings: typeof searchWarnings;
  readonly recover: (error: ItemQueryError) => ReturnType<typeof engineReply>;
  readonly features: readonly RegExp[];
}

function conditionRecovery(error: ItemQueryError) {
  const { fault, diagnostic } = error;
  if (!indexAdvice(fault) || diagnostic.form === "two-keys")
    return engineReply(error);
  const { excerpt: _excerpt, ...facts } = diagnostic;
  return describe(
    { ...facts, suggestions: [] },
    line("search-unavailable", quote(error.location.argument)),
  );
}

export const SEARCH_HELP = {
  index: {
    section: INDEXED_SEARCH.text,
    limit: `
  A search reads a window of the newest matches of each index. With a
  positive limit, it reads more windows while the rows do not pass the
  limit. With group, these are the rows of all groups together, so a group
  can have fewer rows than the limit when an index says cut. With
  limit=all, it reads one window, and search.indexes[].cut is true for an
  index that has more matches.`,
    group: ", and with a search each match of its\n  window",
    exportMatches: ` matches gives one line for each match in its cell, such as
  [annotation, comment, p. 12] and the snippet; the ranges stay in JSON.`,
    hints: SEARCH_WARNING_HINTS,
    warnings: searchWarnings,
    recover: engineReply,
    features: [
      /\b(?:vault|annotation-image|plugin log|library scope|this[.-](?:item|attachment)|on this device|on this machine|local Zotero)\b/iu,
      /\b(?:exports?(?!-unavailable:)|cancel\w*|output|csv|tsv|file receipts?)\b/iu,
      /\b(?:prefix[- ](?:search|match|quer|look)|(?:search|match|word) (?:by )?prefix|start of a longer word|full[- ]text|word search|search for a word|search units?|matched units?|search\.(?:terms|rest|indexes|found)|(?:paper|annotation|unit|word) index\b)/iu,
      /\b(?:matchCount|relevance(?!-without-search:)|snippets?|ranges|phrases?|words|searchKinds|longPhrase|droppedTerms|atLeast)\b/iu,
      /\b(?:a|one|second|another|extra|first|last|search|additional|more|new|single|next) word\b/iu,
      /\b(?:match\.(?:colorName|color|tags)|memory OR attention|search index|index of|windows? of (?:the newest )?matches)\b/iu,
      /\bmatches (?:cell|gives|holds|field|in fields)|(?:fields?[= ]|,|request |add |include |use |return )matches\b/iu,
    ],
  },
  none: {
    section: CONDITIONS_SEARCH.text,
    limit: "",
    group: "",
    exportMatches: "",
    hints: CONDITION_HINTS,
    warnings: conditionWarnings,
    recover: conditionRecovery,
    features: [],
  },
} satisfies Record<WordSearch, SearchHelp>;
