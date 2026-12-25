import { TEXT_INSIDE } from "@zotlit/db/search/limits";
import type { QuerySearch } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

type ShortWord =
  /** The word needs more letters to find longer words that start with it, and still more to find them inside. */
  | {
      readonly _tag: "Start";
      readonly letters: number;
      readonly inside: number;
    }
  /** One number of letters finds longer words by their start and by their inside. */
  | { readonly _tag: "Inside"; readonly letters: number }
  /** Only the part after the hyphen is too short. Such a word finds nothing inside a longer word. */
  | { readonly _tag: "Hyphen"; readonly letters: number };

const JOINER = /['’ʼ\-‐‑]/u;

/** Why a word of the search is too short to find longer words, else null. Each index that has a least length has the same one on one device. */
export function shortWord({
  indexes,
  terms,
}: Pick<QuerySearch, "indexes" | "terms">): ShortWord | null {
  const letters = indexes.find(
    ({ wordStartLetters }) => wordStartLetters !== undefined,
  )?.wordStartLetters;
  if (letters === undefined) return null;
  const onePart = terms
    .flat()
    .some(
      ({ text, quoted, excluded }) =>
        !quoted &&
        !excluded &&
        !JOINER.test(text) &&
        Array.from(text).length < TEXT_INSIDE,
    );
  if (!onePart) return { _tag: "Hyphen", letters };
  return letters < TEXT_INSIDE
    ? { _tag: "Start", letters, inside: TEXT_INSIDE }
    : { _tag: "Inside", letters };
}

/** What an empty view says when a word of its search is too short to find longer words, else null. */
export function shortWordHint(
  search: QuerySearch | null | undefined,
): string | null {
  const short = search ? shortWord(search) : null;
  switch (short?._tag) {
    case undefined:
      return null;
    case "Start":
      return m.search_short_word_hint(short);
    case "Inside":
      return m.search_short_word_hint_inside(short);
    case "Hyphen":
      return m.search_short_word_hint_hyphen(short);
  }
}
