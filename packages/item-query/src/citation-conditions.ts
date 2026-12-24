import { Effect } from "effect";

import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey, SearchToken } from "@zotlit/shared/search-string";

import type {
  CitationsRequest,
  FoundCitations,
  PaperItems,
  SearchCondition,
  SearchIndexCoverage,
  UnreadPaper,
} from "./search.ts";

type Read<A> = Effect.Effect<A, ItemQueryReaderError, ItemQueryDatabase>;

export interface NamedPaper {
  readonly indexedKey: string;
  readonly title: string | null;
}

export interface CitationVocabulary {
  /** For each folded text, the papers with this citation key or Zotero item key. */
  readonly papers: (
    folded: ReadonlySet<string>,
  ) => Read<ReadonlyMap<string, readonly NamedPaper[]>>;
  readonly citations: (
    request: Omit<CitationsRequest, "libraryIDs">,
  ) => Read<FoundCitations>;
}

const DIRECTIONS = {
  cites: "citing",
  citedby: "cited",
} as const satisfies Partial<Record<SearchKey, CitationsRequest["direction"]>>;

export type CitationKey = keyof typeof DIRECTIONS;

export const isCitationKey = (key: SearchKey): key is CitationKey =>
  key in DIRECTIONS;

export interface CitationValue extends Pick<
  SearchCondition,
  "unknown" | "unread" | "titles"
> {
  readonly keys: readonly string[];
}

export interface CitationValues {
  readonly of: (token: SearchToken<SearchKey>) => CitationValue | null;
  readonly coverage: SearchIndexCoverage;
  /** The other items of the paper of each item that a condition without - finds. Null: no such condition. */
  readonly itemsOfPaper: ReadonlyMap<string, PaperItems> | null;
}

function unreadOf(
  papers: readonly NamedPaper[],
  { unread }: FoundCitations,
): UnreadPaper | null {
  const reasons = papers.map(({ indexedKey }) => unread.get(indexedKey));
  if (reasons.length === 0 || reasons.includes(undefined)) return null;
  return reasons.includes("no-text") ? "no-text" : "no-pdf";
}

/** The papers of each `cites:` and `citedby:`, or null for a search with neither. */
export const readCitationValues = Effect.fnUntraced(function* (
  tokens: readonly SearchToken<SearchKey>[],
  vocabulary: CitationVocabulary,
): Effect.fn.Return<
  CitationValues | null,
  ItemQueryReaderError,
  ItemQueryDatabase
> {
  const own = tokens.flatMap(({ name, text, excluded }) =>
    isCitationKey(name)
      ? [{ key: name, folded: searchFold(text), excluded }]
      : [],
  );
  if (own.length === 0) return null;
  const named = yield* vocabulary.papers(
    new Set(own.map(({ folded }) => folded)),
  );
  const papersOf = (folded: string) => named.get(folded) ?? [];
  const found = new Map<CitationKey, FoundCitations>();
  for (const [key, ofKey] of Map.groupBy(own, ({ key }) => key)) {
    const papers = new Set(
      ofKey.flatMap(({ folded }) =>
        papersOf(folded).map(({ indexedKey }) => indexedKey),
      ),
    );
    const citations = yield* vocabulary.citations({
      direction: DIRECTIONS[key],
      papers: [...papers],
    });
    found.set(key, citations);
  }
  const foundOf = (key: CitationKey, folded: string): PaperItems[] =>
    papersOf(folded).flatMap(
      ({ indexedKey }) => found.get(key)!.papers.get(indexedKey) ?? [],
    );

  const included = own.filter(({ excluded }) => !excluded);
  const itemsOfPaper = new Map<string, PaperItems>();
  for (const { key, folded } of included)
    for (const items of foundOf(key, folded))
      for (const item of items)
        itemsOfPaper.set(item, [...(itemsOfPaper.get(item) ?? []), ...items]);

  const states = [...found.values()].map(({ state }) => state);
  return {
    of: ({ name, text }) => {
      if (!isCitationKey(name)) return null;
      const folded = searchFold(text);
      const papers = papersOf(folded);
      const unread = unreadOf(papers, found.get(name)!);
      const titles = new Set(papers.flatMap(({ title }) => title ?? []));
      return {
        keys: [...new Set(foundOf(name, folded).flat())],
        ...(papers.length === 0 && { unknown: true }),
        ...(unread && { unread }),
        ...(titles.size > 0 && { titles: [...titles] }),
      };
    },
    coverage: {
      index: "citations",
      state:
        states.find(({ _tag }) => _tag === "Unavailable") ??
        states.find((state) => state._tag === "Ready" && state.updating) ??
        states[0]!,
      cut: false,
    },
    itemsOfPaper: included.length > 0 ? itemsOfPaper : null,
  };
});
