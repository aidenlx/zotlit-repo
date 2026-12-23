import type { Ask, AskInput } from "#core/search-view/model.ts";
import { Option, Schema } from "effect";

import { askOf } from "#core/search-view/model.ts";
import { HIT_KINDS, SEARCH_SORTS } from "#core/search-view/tables.ts";

/** The state of a leaf, which holds the typed text as `text`. */
interface Saved extends Pick<AskInput, "kinds" | "sort"> {
  readonly text: AskInput["typed"];
}

const FIRST: Saved = { text: "", kinds: [], sort: "relevance" };

const askOfSaved = ({ text: typed, kinds, sort }: Saved) =>
  askOf({ typed, kinds, sort });

export const FIRST_ASK = askOfSaved(FIRST);

const SAVED = {
  text: Schema.String,
  kinds: Schema.Array(Schema.Literals(HIT_KINDS.map(({ kind }) => kind))),
  sort: Schema.Literals(SEARCH_SORTS.map(({ sort }) => sort)),
} satisfies { [K in keyof Saved]: Schema.Codec<Saved[K]> };

function savedField<K extends keyof Saved>(
  saved: Readonly<Record<string, unknown>>,
  key: K,
): Saved[K] {
  return Option.getOrElse(
    Schema.decodeUnknownOption(SAVED[key] as Schema.Codec<Saved[K]>)(
      saved[key],
    ),
    () => FIRST[key],
  );
}

/** The text, kinds and sort that a leaf saved, each one kept only while it is still valid. */
export function savedAsk(state: unknown): Ask {
  if (typeof state !== "object" || state === null) return FIRST_ASK;
  const saved = state as Readonly<Record<string, unknown>>;
  return askOfSaved({
    text: savedField(saved, "text"),
    kinds: [...new Set(savedField(saved, "kinds"))],
    sort: savedField(saved, "sort"),
  });
}

export const askState = ({ typed, kinds, sort }: Ask) => ({
  text: typed,
  kinds: [...kinds],
  sort,
});
