import { Order } from "effect";

import type { SearchKind } from "@zotlit/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey } from "@zotlit/shared/search-string";

import type { ValuePlace } from "./caret.ts";

export type AuthorNote =
  /** The one full name that the family name stands for. */
  | { readonly _tag: "Name"; readonly name: string }
  /** The count of full names that share the family name. */
  | { readonly _tag: "Names"; readonly count: number };

export interface ValueCount {
  /** The text of the condition, before quotes. */
  readonly value: string;
  /** The papers that the rest of the search leaves with this value. */
  readonly papers: number;
}

export interface AuthorCount extends ValueCount {
  readonly note: AuthorNote | null;
}

export interface CollectionCount extends ValueCount {
  /** Root first. */
  readonly path: readonly string[];
}

export interface YearCount {
  readonly year: number;
  readonly papers: number;
}

/** The values of one key in the papers that the rest of a search leaves. */
export type SearchValues =
  | {
      readonly key: "tag";
      readonly values: readonly ValueCount[];
      readonly cut: boolean;
    }
  | {
      readonly key: "author";
      readonly values: readonly AuthorCount[];
      readonly cut: boolean;
    }
  | {
      readonly key: "year";
      readonly years: readonly YearCount[];
      /** The year of the calendar when the values were read. */
      readonly thisYear: number;
    }
  /** Each value is the name of a Zotero item type. */
  | { readonly key: "type"; readonly values: readonly ValueCount[] }
  | {
      readonly key: "collection";
      readonly collections: readonly CollectionCount[];
    }
  /** Each value is a color name of ZotLit. */
  | { readonly key: "color"; readonly values: readonly ValueCount[] };

const WORD_START = /[^\p{L}\p{M}\p{N}]/u;
const WORD_BREAKS = /[^\p{L}\p{M}\p{N}]+/u;

/** How well a text fits what the person typed: the whole text (4), its start, the start of a word, all typed words somewhere, or not (0). Both are folded. */
export function fit(text: string, typed: string): 0 | 1 | 2 | 3 | 4 {
  if (text === typed) return 4;
  if (typed === "" || text.startsWith(typed)) return 3;
  const at = text.indexOf(typed);
  if (at > 0 && WORD_START.test(text.charAt(at - 1))) return 2;
  if (at > 0) return 1;
  const words = typed.split(WORD_BREAKS).filter((word) => word !== "");
  return words.length > 1 && words.every((word) => text.includes(word)) ? 1 : 0;
}

/** The entries that fit the typed text: the best fit first, then the most papers, then the name. */
export function narrow<Entry extends ValueCount>(
  entries: readonly Entry[],
  typed: string,
  texts: (entry: Entry) => readonly string[] = ({ value }) => [value],
): readonly Entry[] {
  const folded = searchFold(typed.trim());
  return entries
    .flatMap((entry) => {
      const best = Math.max(
        ...texts(entry).map((text, at) => {
          const found = fit(searchFold(text), folded);
          return at === 0 ? found * 2 : Math.max(0, found * 2 - 1);
        }),
      );
      return best > 0 ? [{ entry, best }] : [];
    })
    .toSorted(
      Order.combineAll([
        Order.mapInput(Order.flip(Order.Number), ({ best }) => best),
        Order.mapInput(Order.flip(Order.Number), ({ entry }) => entry.papers),
        Order.mapInput(Order.String, ({ entry }) => entry.value),
      ]),
    )
    .map(({ entry }) => entry);
}

export const authorTexts = ({ value, note }: AuthorCount) =>
  note?._tag === "Name" ? [value, note.name] : [value];

/** A question for the values of a key. */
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

/** The question for a place, or null when the last read answers it or is on its way to. The typed text narrows an answer in the popup, and asks again only when the answer left values out. */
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
      !("cut" in values && values.cut));
  return ask.typed === typed || (whole && typed.startsWith(ask.typed))
    ? null
    : next;
}
