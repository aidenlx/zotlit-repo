import type { SearchValues } from "#worker/item-query/value-counts.ts";

import type { SearchKind } from "@zotlit/item-query";
import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import type { SearchKey } from "@zotlit/shared/search-string";

import type { ValuePlace } from "./caret.ts";

export interface ValuesAsk {
  readonly key: SearchKey;
  readonly search: string | null;
  readonly searchKinds: readonly SearchKind[];
  readonly cloudPages?: CloudPages;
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

/** True when the values of a read hold each value that fits a typed text of its place. A longer text only narrows them, unless the answer left values out, or came before ZotLit had found the citations in each PDF. */
export const answersTyped = (
  { ask, values, reading }: ValuesRead,
  typed: string,
): boolean => {
  if (reading) return false;
  const whole =
    values !== null &&
    values !== "failed" &&
    !("cut" in values && values.cut) &&
    !(
      "state" in values &&
      values.state._tag === "Ready" &&
      values.state.updating
    );
  return ask.typed === typed || (whole && typed.startsWith(ask.typed));
};

/** The question for a place, or null when the last read answers it or is on its way to. */
export function nextRead(
  last: ValuesRead | null,
  place: Pick<ValuePlace, "key" | "rest" | "typed">,
  reads: Pick<ValuesAsk, "searchKinds" | "cloudPages">,
): ValuesAsk | null {
  const { key, rest: search, typed } = place;
  const next = { key, search, ...reads, typed };
  if (
    last === null ||
    !readsPlace(last, place) ||
    last.ask.searchKinds.join(" ") !== reads.searchKinds.join(" ") ||
    last.ask.cloudPages !== reads.cloudPages
  )
    return next;
  const onItsWay = last.reading && typed.startsWith(last.ask.typed);
  return onItsWay || answersTyped(last, typed) ? null : next;
}
