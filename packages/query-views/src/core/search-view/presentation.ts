import type { SearchIndexCoverage, SearchIndexState } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { MORE_HITS } from "./answer.ts";
import type { Paper, SearchViewState, Shown } from "./model.ts";

type Unavailable = Extract<SearchIndexState, { _tag: "Unavailable" }>;

export type IndexLine =
  | { readonly _tag: "Unavailable"; readonly reason: Unavailable["reason"] }
  | { readonly _tag: "Building"; readonly done: number; readonly total: number }
  | { readonly _tag: "Updating" }
  | { readonly _tag: "Cut" };

export function indexLine(
  indexes: readonly SearchIndexCoverage[],
): IndexLine | null {
  const states = indexes.map(({ state }) => state);
  const unavailable = states.find(
    (state): state is Unavailable => state._tag === "Unavailable",
  );
  if (unavailable) return { _tag: "Unavailable", reason: unavailable.reason };
  const building = states.find((state) => state._tag === "Building");
  if (building) return building;
  if (states.some((state) => state._tag === "Ready" && state.updating))
    return { _tag: "Updating" };
  if (indexes.some(({ cut }) => cut)) return { _tag: "Cut" };
  return null;
}

export const unitsBuilding = (indexes: readonly SearchIndexCoverage[]) =>
  indexes.some(
    ({ index, state }) => index === "units" && state._tag === "Building",
  );

export const shownIndexes = (shown: Shown | null) =>
  shown?.search?.indexes ?? [];

function unavailableText(reason: Unavailable["reason"]): string {
  switch (reason) {
    case "search-tokenizer":
      return m.search_view_index_no_tokenizer();
    case "sqlite-engine":
      return m.search_view_index_no_engine();
    case "index":
      return m.search_view_index_failed();
  }
}

export function indexLineText(line: IndexLine): string {
  switch (line._tag) {
    case "Unavailable":
      return unavailableText(line.reason);
    case "Building":
      return m.search_view_index_building({
        done: line.done,
        total: line.total,
      });
    case "Updating":
      return m.search_view_index_updating();
    case "Cut":
      return m.search_view_index_cut();
  }
}

export const atLeast = (shown: Shown) =>
  shownIndexes(shown).some(({ cut }) => cut);

export const countText = (count: number, lowerBound: boolean) =>
  lowerBound
    ? m.search_view_count_at_least({ count })
    : m.search_view_count({ count });

export function moreHits(
  paper: Paper,
): { readonly show: number; readonly left: number } | null {
  const left = paper.matchCount - paper.listed;
  if (paper.exhausted || left <= 0) return null;
  return { show: Math.min(left, MORE_HITS), left };
}

export function moreHitsText({
  show,
  left,
}: {
  readonly show: number;
  readonly left: number;
}): string {
  return show === left
    ? m.search_view_show_more({ count: show })
    : m.search_view_show_more_of({ count: show, left });
}

const PAGE_RANGE = /\d\s*[-‐‑‒–—]\s*(?=\d)/gu;

export const pageText = (label: string) =>
  m.search_view_page({
    page: label.replaceAll(PAGE_RANGE, (found) => `${found[0]}–`),
  });

export function liveText(state: SearchViewState): string | null {
  if (state._tag !== "Answered") return null;
  const { shown } = state;
  if (shown.papers.length === 0) return m.search_view_live_nothing();
  const cut = atLeast(shown);
  const matches = shown.papers.reduce(
    (sum, paper) => sum + paper.matchCount,
    0,
  );
  return m.search_view_live_found({
    papers: shown.matched,
    papersText: countText(shown.matched, cut),
    matches,
    matchesText: countText(matches, cut || shown.more),
  });
}

export type ListShown =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Blank" }
  | { readonly _tag: "Rows"; readonly shown: Shown; readonly busy: boolean }
  | { readonly _tag: "NothingFound"; readonly shown: Shown };

export function listShown(state: SearchViewState): ListShown {
  if (state._tag === "Empty") return { _tag: "Help" };
  const { shown } = state;
  if (shown === null) return { _tag: "Blank" };
  if (shown.papers.length === 0) return { _tag: "NothingFound", shown };
  return { _tag: "Rows", shown, busy: state._tag === "Asking" };
}
