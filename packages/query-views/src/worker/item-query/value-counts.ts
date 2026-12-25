import { Order } from "effect";

import type { CreatorLine, SearchIndexState } from "@zotlit/item-query";
import { searchFold } from "@zotlit/shared/search-fold";

export type AuthorNote =
  /** The full name of the one person that the value finds. */
  | { readonly _tag: "Name"; readonly name: string }
  /** The count of full names that the value finds. */
  | { readonly _tag: "Names"; readonly count: number };

export interface ValueCount {
  /** The text of the condition, before quotes. */
  readonly value: string;
  /** The papers that the rest of the search leaves with this value. */
  readonly papers: number;
}

export interface AuthorCount extends ValueCount {
  /** Whose papers `papers` counts. */
  readonly note: AuthorNote | null;
  /** True for a family name whose papers are mostly of people who have it as a given name or an initial, such as "P". */
  readonly mostlyOthers: boolean;
}

export interface CollectionCount extends ValueCount {
  /** Root first. */
  readonly path: readonly string[];
}

/** The value is a citation key that names only this paper, or else the indexed key of its first item. */
export interface PaperCount extends ValueCount {
  readonly title: string;
  readonly creators: CreatorLine | null;
  readonly year: number | null;
  readonly citationKey: string | null;
}

export interface YearCount {
  readonly year: number;
  readonly papers: number;
  /** For each of these papers that also has an item of an earlier year, the last such year: a span with both years counts the paper once. */
  readonly earlier?: readonly number[];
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
  | { readonly key: "color"; readonly values: readonly ValueCount[] }
  | {
      readonly key: "cites" | "citedby";
      readonly values: readonly PaperCount[];
      readonly cut: boolean;
      readonly state: SearchIndexState;
    };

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

export function paperTexts({
  value,
  title,
  creators,
  year,
  citationKey,
}: PaperCount): readonly string[] {
  const names = creators?.fullNames ?? [];
  const about = [title, ...names, year ?? ""];
  return [...about, citationKey ?? "", about.join(" "), value]
    .map(String)
    .filter((text) => text !== "");
}

const QUOTE = /["“”＂]/u;

/** False for a value that holds a quote mark: the search text has no form for it. */
export const canWrite = (value: string) => !QUOTE.test(value);
