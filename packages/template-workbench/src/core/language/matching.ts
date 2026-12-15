import type { FoldedText } from "@zotlit/shared/search-fold";
import { searchFold } from "@zotlit/shared/search-fold";

import type { Suggestion, SuggestionConfig } from "./suggestions.ts";

export function rankSuggestions(
  options: Suggestion[],
  query: string,
  config: SuggestionConfig,
): Suggestion[] {
  const fields = config.fields ?? [];
  const pinned = options.filter((option) => option.pinned);
  const needle = searchFold(query);
  return options
    .filter((option) => !option.pinned)
    .map((option, index) => {
      const common = fields.findIndex((field) => field.path === option.path);
      const displayLabel = common < 0 ? option.label : fields[common]!.label;
      const score = query
        ? Math.min(
            ...[option.label, displayLabel, option.path ?? ""].map((text) =>
              matchScore(text, needle),
            ),
          )
        : 0;
      return {
        option: common < 0 ? option : { ...option, displayLabel },
        score,
        order: common < 0 ? fields.length + index : common,
      };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) =>
      a.score - b.score !== 0 ? a.score - b.score : a.order - b.order,
    )
    .map(({ option }) => option)
    .concat(pinned);
}

export function matchScore(value: string, needle: FoldedText): number {
  const text = searchFold(value);
  if (text === needle) return 0;
  if (text.startsWith(needle)) return 1;
  let offset = 0;
  for (const char of needle) {
    const found = text.indexOf(char, offset);
    if (found < 0) return Infinity;
    offset = found + 1;
  }
  return 2;
}
