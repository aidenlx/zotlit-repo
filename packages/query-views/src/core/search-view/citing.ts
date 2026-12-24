import type {
  CitingPaper,
  CitingPaperCounts,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { SearchViewState } from "./model.ts";

export type CitingList =
  | { readonly _tag: "Reading" }
  | { readonly _tag: "Failed" }
  | { readonly _tag: "Read"; readonly papers: readonly CitingPaper[] };

export type CitingState =
  | { readonly _tag: "None" }
  | {
      readonly _tag: "Read";
      readonly counts: CitingPaperCounts;
      readonly lists: ReadonlyMap<string, CitingList>;
    };

export type CitingEvent =
  | { readonly _tag: "Cleared" }
  | {
      readonly _tag: "Counted";
      readonly papers: readonly string[];
      readonly counts: CitingPaperCounts;
    }
  | { readonly _tag: "Opened"; readonly paper: string }
  | { readonly _tag: "Closed"; readonly paper: string }
  | {
      readonly _tag: "Listed";
      readonly paper: string;
      readonly list: CitingList;
    };

export const NO_CITING: CitingState = { _tag: "None" };

const withList = (
  state: CitingState,
  paper: string,
  list: CitingList | null,
): CitingState => {
  if (state._tag === "None") return state;
  const lists = new Map(state.lists);
  if (list === null) lists.delete(paper);
  else lists.set(paper, list);
  return { ...state, lists };
};

export function citingStep(
  state: CitingState,
  event: CitingEvent,
): CitingState {
  switch (event._tag) {
    case "Cleared":
      return NO_CITING;
    case "Counted":
      return {
        _tag: "Read",
        counts: event.counts,
        lists: new Map(
          event.papers.flatMap((paper) => {
            const list = listOf(state, paper);
            return list === null ? [] : [[paper, list]];
          }),
        ),
      };
    case "Opened":
      return withList(state, event.paper, { _tag: "Reading" });
    case "Closed":
      return withList(state, event.paper, null);
    case "Listed":
      return listOf(state, event.paper) === null
        ? state
        : withList(state, event.paper, event.list);
  }
}

export const listOf = (state: CitingState, paper: string): CitingList | null =>
  state._tag === "None" ? null : (state.lists.get(paper) ?? null);

/** An open list and its count always agree: the list is the newer of the two after its read, and `staleLists` gives it back when the count is. */
export function citedCount(state: CitingState, paper: string): number {
  if (state._tag === "None") return 0;
  const list = state.lists.get(paper);
  return list?._tag === "Read"
    ? list.papers.length
    : (state.counts.counts.get(paper) ?? 0);
}

export const settledIn = (state: CitingState) =>
  state._tag === "None" || state.counts.settled;

/** While PDFs are read, an open list with the same count waits for the last read of the counts. */
export function staleLists(
  state: CitingState,
  { polled }: { readonly polled: boolean },
): string[] {
  if (state._tag === "None") return [];
  const { counts, lists } = state;
  const rereadAll = !polled || counts.settled;
  return Array.from(lists).flatMap(([paper, list]) =>
    list._tag !== "Failed" &&
    (rereadAll ||
      (list._tag === "Read" &&
        list.papers.length !== (counts.counts.get(paper) ?? 0)))
      ? [paper]
      : [],
  );
}

export function papersToCount(
  before: SearchViewState,
  now: SearchViewState,
): readonly string[] | null {
  if (now._tag !== "Answered") return null;
  const { papers } = now.shown;
  return before._tag === "Answered" &&
    before.ask === now.ask &&
    before.shown.papers.length === papers.length
    ? null
    : papers.map(({ key }) => key);
}
