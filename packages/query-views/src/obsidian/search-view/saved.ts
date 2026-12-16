import type { Ask } from "#core/search-view/model.ts";
import { Option, Schema } from "effect";

import { HIT_KINDS, SEARCH_SORTS } from "#core/search-view/tables.ts";

export const FIRST_ASK: Ask = { text: "", kinds: [], sort: "relevance" };

const SAVED = {
  text: Schema.String,
  kinds: Schema.Array(Schema.Literals(HIT_KINDS.map(({ kind }) => kind))),
  sort: Schema.Literals(SEARCH_SORTS.map(({ sort }) => sort)),
} satisfies { [K in keyof Ask]: Schema.Codec<Ask[K]> };

function savedField<K extends keyof Ask>(
  saved: Readonly<Record<string, unknown>>,
  key: K,
): Ask[K] {
  return Option.getOrElse(
    Schema.decodeUnknownOption(SAVED[key] as Schema.Codec<Ask[K]>)(saved[key]),
    () => FIRST_ASK[key],
  );
}

/** The text, kinds and sort that a leaf saved, each one kept only while it is still valid. */
export function savedAsk(state: unknown): Ask {
  if (typeof state !== "object" || state === null) return FIRST_ASK;
  const saved = state as Readonly<Record<string, unknown>>;
  return {
    text: savedField(saved, "text"),
    kinds: [...new Set(savedField(saved, "kinds"))],
    sort: savedField(saved, "sort"),
  };
}

export const askState = ({ text, kinds, sort }: Ask) => ({
  text,
  kinds: [...kinds],
  sort,
});
