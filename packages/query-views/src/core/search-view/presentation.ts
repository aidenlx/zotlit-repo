import type { SearchFault } from "#core/search-input/fault.ts";
import type { SearchReading } from "#core/search-input/field.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import type { SearchIndexCoverage, SearchIndexState } from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { MORE_HITS } from "./answer.ts";
import type { Ask, Paper, SearchViewState, Shown } from "./model.ts";
import { countsOf } from "./model.ts";
import type { HitKind } from "./tables.ts";
import { HIT_KINDS, INDEX_OF_KIND } from "./tables.ts";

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

export interface KindCount {
  readonly kind: HitKind;
  readonly count: number | null;
  readonly atLeast: boolean;
}

/** A count of 0 or more shows no number: the kinds of an index share one window, so another kind can fill it. */
export function kindCounts(shown: Shown | null): readonly KindCount[] {
  const counts = shown === null ? {} : countsOf(shown);
  return HIT_KINDS.map(({ kind }) => {
    const found = counts[kind];
    return found === undefined || (found.atLeast && found.count === 0)
      ? { kind, count: null, atLeast: false }
      : { kind, count: found.count, atLeast: found.atLeast };
  });
}

/** The matches of each kind when each index that the search read has a count, else the matches of the shown papers. */
function matchTotal(shown: Shown): { count: number; atLeast: boolean } {
  const counts = countsOf(shown);
  const found = Object.values(counts);
  const counted = shownIndexes(shown).every(({ index }) =>
    SEARCH_KINDS.some(
      (kind) => INDEX_OF_KIND[kind] === index && counts[kind] !== undefined,
    ),
  );
  if (found.length === 0 || !counted)
    return {
      count: shown.papers.reduce((sum, paper) => sum + paper.matchCount, 0),
      atLeast: atLeast(shown) || shown.more,
    };
  return {
    count: found.reduce((sum, { count }) => sum + count, 0),
    atLeast: found.some(({ atLeast }) => atLeast),
  };
}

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

/** After a read of "Show more": the first new row takes the focus, else the last row once the button has left; null while the button stays, as it does while it reads or after it failed. */
export const focusAfterMore = ({
  from,
  count,
  more,
}: {
  readonly from: number;
  readonly count: number;
  readonly more: boolean;
}): number | null =>
  count > from ? from : more || count === 0 ? null : count - 1;

export const pageText = (label: string) =>
  m.search_view_page({
    page: label.replaceAll(PAGE_RANGE, (found) => `${found[0]}–`),
  });

const indexesReady = (shown: Shown) =>
  shownIndexes(shown).every(({ state }) => state._tag === "Ready");

export function liveText(state: SearchViewState): string | null {
  if (state._tag !== "Answered") return null;
  const { shown } = state;
  if (shown.papers.length === 0) {
    const line = indexesReady(shown) ? null : indexLine(shownIndexes(shown));
    if (line === null) return m.search_view_live_nothing();
    return line._tag === "Building"
      ? m.search_view_live_building()
      : indexLineText(line);
  }
  const matches = matchTotal(shown);
  return m.search_view_live_found({
    papers: shown.matched,
    papersText: countText(shown.matched, atLeast(shown)),
    matches: matches.count,
    matchesText: countText(matches.count, matches.atLeast),
  });
}

export type ListShown =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Blank" }
  | { readonly _tag: "Rows"; readonly shown: Shown; readonly busy: boolean }
  | { readonly _tag: "NothingFound"; readonly shown: Shown };

/** An answer with no paper says "nothing found" only when each index that the search read is ready; while one builds or is unavailable, its index line is the whole answer. */
export function listShown(state: SearchViewState): ListShown {
  if (state._tag === "Empty") return { _tag: "Help" };
  const { shown } = state;
  if (shown === null) return { _tag: "Blank" };
  if (shown.papers.length === 0)
    return indexesReady(shown)
      ? { _tag: "NothingFound", shown }
      : { _tag: "Blank" };
  return { _tag: "Rows", shown, busy: state._tag === "Asking" };
}

/** An answer with no paper offers to search all kinds while a kind is pressed. */
export const offersAllKinds = (shown: Shown) => shown.ask.kinds.length > 0;

export function readingOf(state: SearchViewState): SearchReading | null {
  const shown = state._tag === "Empty" ? null : state.shown;
  return shown?.search ? { text: shown.ask.text, search: shown.search } : null;
}

export function searchFault(ask: Ask, fault: Diagnostic): SearchFault {
  const span =
    fault.location?.argument === "search" ? fault.location.span : undefined;
  return {
    text: ask.text,
    message: fault.message,
    hint: fault.hint,
    ...(fault.form && { form: fault.form }),
    ...(span && { span: { from: span.from, to: span.to } }),
  };
}

export const faultOf = (state: SearchViewState): SearchFault | null =>
  state._tag === "Faulted" ? searchFault(state.ask, state.fault) : null;
