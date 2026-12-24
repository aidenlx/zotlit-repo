import type { CitationTerm } from "@zotlit/item-query";
import type {
  CitationPair,
  CitationPlace,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { Shown } from "./model.ts";

/** By `placeId`. Null: no PDF shows the citation. */
export type CitationPlaces = ReadonlyMap<string, CitationPlace | null>;

const pairOf = ({ key, papers }: CitationTerm, paper: string): CitationPair =>
  key === "cites"
    ? { citing: [paper], cited: papers }
    : { citing: papers, cited: [paper] };

const placeId = (pair: CitationPair) => JSON.stringify(pair);

export const pairsOf = ({
  terms,
  papers,
}: Pick<Shown, "terms" | "papers">): ReadonlyMap<string, CitationPair> =>
  new Map(
    papers.flatMap(({ key }) =>
      terms.flat().map((term) => {
        const pair = pairOf(term, key);
        return [placeId(pair), pair];
      }),
    ),
  );

export type CitationLine =
  | { readonly _tag: "Reading" }
  | {
      readonly _tag: "Read";
      /** Null when the search has one term, so that the line needs no name. */
      readonly term: CitationTerm | null;
      readonly place: CitationPlace;
    };

/** The lines of one paper, in the order of the terms. A paper meets one or more of the terms that OR joins, and which ones is known only from their places. */
export function citationLines(
  terms: Shown["terms"],
  paper: string,
  places: CitationPlaces,
): CitationLine[] {
  const named = terms.flat().length > 1;
  return terms.flatMap((group): CitationLine[] => {
    const found = group.map((term) => ({
      term: named ? term : null,
      place: places.get(placeId(pairOf(term, paper))),
    }));
    if (found.some(({ place }) => place === undefined))
      return [{ _tag: "Reading" }];
    return found.flatMap(({ term, place }) =>
      place ? [{ _tag: "Read" as const, term, place }] : [],
    );
  });
}
