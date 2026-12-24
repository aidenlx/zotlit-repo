import type { SearchValues } from "#worker/item-query/value-counts.ts";

import type { SearchKind } from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";

import type { ValuePlace } from "./caret.ts";

export interface ValuesAsk {
  readonly key: SearchKey;
  readonly search: string | null;
  readonly searchKinds: readonly SearchKind[];
  readonly typed: string;
}

/** The last question and what is known of its values. */
export interface ValuesRead {
  readonly ask: ValuesAsk;
  /** The answer, or the one before it while the new one is read; null when there is none yet. */
  readonly values: SearchValues | "failed" | null;
  readonly reading: boolean;
}

/** True when a read is of the values of the place, whatever the person typed of the value. */
export const readsPlace = (
  { ask }: ValuesRead,
  { key, rest }: Pick<ValuePlace, "key" | "rest">,
): boolean => ask.key === key && ask.search === rest;

/** True when the values of a read answer the typed text of the place. An answer that left no value out also answers a longer text. */
export const answersPlace = (
  read: ValuesRead,
  place: Pick<ValuePlace, "key" | "rest" | "typed">,
): boolean =>
  !read.reading && nextRead(read, place, read.ask.searchKinds) === null;

/** The question for a place, or null when the last read answers it or is on its way to. The typed text narrows an answer in the popup, and asks again only when the answer left values out, or came before ZotLit had found the citations in each PDF. */
export function nextRead(
  last: ValuesRead | null,
  place: Pick<ValuePlace, "key" | "rest" | "typed">,
  searchKinds: readonly SearchKind[],
): ValuesAsk | null {
  const { key, rest: search, typed } = place;
  const next = { key, search, searchKinds, typed };
  if (
    last === null ||
    !readsPlace(last, place) ||
    last.ask.searchKinds.join(" ") !== searchKinds.join(" ")
  )
    return next;
  const { ask, values, reading } = last;
  const whole =
    reading ||
    (values !== null &&
      values !== "failed" &&
      !("cut" in values && values.cut) &&
      !(
        "state" in values &&
        values.state._tag === "Ready" &&
        values.state.updating
      ));
  return ask.typed === typed || (whole && typed.startsWith(ask.typed))
    ? null
    : next;
}
