import { TEXT_INSIDE } from "@zotlit/db/search/limits";
import type { QuerySearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

/** What an empty view says when a word of its search is too short to find longer words, else null. Each index that has a least length has the same one on one device. */
export function shortWordHint(
  search: QuerySearch | null | undefined,
): string | null {
  const letters = search?.indexes.find(
    ({ wordStartLetters }) => wordStartLetters !== undefined,
  )?.wordStartLetters;
  return letters === undefined
    ? null
    : m.search_short_word_hint({ inside: TEXT_INSIDE, letters });
}
