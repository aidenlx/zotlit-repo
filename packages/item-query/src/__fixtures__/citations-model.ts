import { SCENARIO_LIBRARIES } from "@zotlit/db-testing/scenario";

import type {
  CitationsRequest,
  FoundCitations,
  PaperItems,
  SearchIndexState,
  UnreadPaper,
} from "#search.ts";

const ITEM_KEY_LENGTH = 8;

export interface CitationsModel {
  readonly cites: readonly (readonly [citing: string, cited: string])[];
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
  { direction, papers, libraryIDs }: CitationsRequest,
): FoundCitations {
  const itemsOf = (key: string): PaperItems =>
    copies.find((items) => items.includes(key)) ?? [key];
  const isInLibraries = (key: string) =>
    Object.values(SCENARIO_LIBRARIES).some(
      ({ libraryID, groupID }) =>
        libraryIDs.includes(libraryID) &&
        key.slice(ITEM_KEY_LENGTH) === (groupID === null ? "" : `g${groupID}`),
    );
  return {
    papers: new Map(
      papers.map((key) => [
        key,
        cites.flatMap(([citing, cited]) => {
          const [near, far] =
            direction === "citing" ? [cited, citing] : [citing, cited];
          const others = itemsOf(far).filter(isInLibraries);
          return itemsOf(key).includes(near) && others.length > 0
            ? [others]
            : [];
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
