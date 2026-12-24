import type {
  CitationsRequest,
  FoundCitations,
  PaperItems,
  SearchIndexState,
  UnreadPaper,
} from "#search.ts";

/** Each paper by the indexed keys of its items. */
export interface CitationsModel {
  /** The first item of a citing paper, then the first item of the paper that it cites. */
  readonly cites: readonly (readonly [citing: string, cited: string])[];
  /** The items of each paper that has more than one. */
  readonly copies?: readonly PaperItems[];
  readonly unread?: Readonly<Record<string, UnreadPaper>>;
  readonly state?: SearchIndexState;
}

export function modelCitations(
  {
    cites,
    copies = [],
    unread = {},
    state = { _tag: "Ready", updating: false },
  }: CitationsModel,
  { direction, papers }: CitationsRequest,
): FoundCitations {
  const itemsOf = (key: string): PaperItems =>
    copies.find((items) => items.includes(key)) ?? [key];
  return {
    papers: new Map(
      papers.map((key) => [
        key,
        cites.flatMap(([citing, cited]) => {
          const [near, far] =
            direction === "citing" ? [cited, citing] : [citing, cited];
          return itemsOf(key).includes(near) ? [itemsOf(far)] : [];
        }),
      ]),
    ),
    unread: new Map(
      direction === "cited"
        ? papers.flatMap((key) => (unread[key] ? [[key, unread[key]]] : []))
        : [],
    ),
    state,
  };
}
