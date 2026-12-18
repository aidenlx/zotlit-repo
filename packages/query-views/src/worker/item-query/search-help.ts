import { indexAdvice } from "@zotlit/item-query";
import type { ItemQueryError } from "@zotlit/item-query";

import type { WordSearch } from "./advice.ts";
import { line, quote, describe, engineReply } from "./render.ts";
import type { SearchWarningCode } from "./search-warnings.ts";
import {
  SEARCH_WARNING_HINTS,
  CONDITION_HINTS,
  searchWarnings,
  conditionWarnings,
} from "./search-warnings.ts";
export type { WordSearch } from "./advice.ts";

interface SearchHelp {
  readonly hints: Record<SearchWarningCode, string>;
  readonly warnings: typeof searchWarnings;
  readonly recover: (error: ItemQueryError) => ReturnType<typeof engineReply>;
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
    hints: SEARCH_WARNING_HINTS,
    warnings: searchWarnings,
    recover: engineReply,
  },
  none: {
    hints: CONDITION_HINTS,
    warnings: conditionWarnings,
    recover: conditionRecovery,
  },
} satisfies Record<WordSearch, SearchHelp>;
