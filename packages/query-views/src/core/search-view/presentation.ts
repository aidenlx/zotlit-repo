import type { SearchFault } from "#core/search-input/fault.ts";
import type { SearchReading } from "#core/search-input/field.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";
import type { SearchCut } from "#worker/item-query/search-cut.ts";

import type {
  SearchIndexCoverage,
  SearchIndexState,
  SearchKind,
} from "@zotlit/item-query";
import {
  countAtLeast,
  PAGE_KIND,
  SEARCH_KINDS,
  searchIndexes,
} from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchTerm } from "@zotlit/shared/search-string";

import { MORE_HITS } from "./answer.ts";
import type { Paper, SearchViewState, Shown } from "./model.ts";
import { hasWords, shownOf } from "./model.ts";
import type { HitKind } from "./tables.ts";
import { HIT_KINDS } from "./tables.ts";

import {
  needsPdfText,
  readingPdfsText,
} from "#core/search-input/citations-text.ts";
import { shortWordHint } from "#core/search-input/short-word.ts";
import { searchCuts, shownCuts } from "#worker/item-query/search-cut.ts";

type Unavailable = Extract<SearchIndexState, { _tag: "Unavailable" }>;

export type IndexLine =
  | { readonly _tag: "Unavailable"; readonly reason: Unavailable["reason"] }
  | { readonly _tag: "Building"; readonly done: number; readonly total: number }
  | { readonly _tag: "Updating" }
  | { readonly _tag: "ReadingPdfs" }
  | { readonly _tag: "Cut"; readonly cuts: readonly SearchCut[] };

function cutsOf(
  indexes: readonly SearchIndexCoverage[],
  terms: readonly SearchTerm[],
): readonly SearchCut[] {
  const cuts = indexes.flatMap((coverage) =>
    searchCuts(coverage, terms).map((cut) => ({ cut })),
  );
  return [
    ...new Map(shownCuts(cuts).map(({ cut }) => [cut.cause, cut])).values(),
  ];
}

export function indexLine(
  indexes: readonly SearchIndexCoverage[],
  terms: readonly SearchTerm[],
): IndexLine | null {
  const states = indexes
    .filter(({ index }) => index !== "pages")
    .map(({ state }) => state);
  const unavailable = states.find(
    (state): state is Unavailable => state._tag === "Unavailable",
  );
  if (unavailable) return { _tag: "Unavailable", reason: unavailable.reason };
  const building = states.find((state) => state._tag === "Building");
  if (building) return building;
  const updating = indexes.filter(
    ({ index, state }) =>
      index !== "pages" && state._tag === "Ready" && state.updating,
  );
  if (updating.length > 0)
    return {
      _tag: updating.every(({ index }) => index === "citations")
        ? "ReadingPdfs"
        : "Updating",
    };
  const pages = indexes.find(({ index }) => index === "pages")?.state;
  if (pages?._tag === "Unavailable" && states.length === 0)
    return { _tag: "Unavailable", reason: pages.reason };
  const cuts = cutsOf(indexes, terms);
  return cuts.length === 0 ? null : { _tag: "Cut", cuts };
}

const termsOf = (shown: Shown) => shown.search?.terms.flat() ?? [];

const lineOf = (shown: Shown | null) =>
  shown && indexLine(shownIndexes(shown), termsOf(shown));

/** True while a later answer can have more. No signal tells when the units are complete or when the search for citations ends. */
export const asksAgain = (indexes: readonly SearchIndexCoverage[]) =>
  indexes.some(
    ({ index, state }) =>
      (index === "units" && state._tag === "Building") ||
      (index === "citations" && state._tag === "Ready" && state.updating),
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
    case "pdf-text":
      return needsPdfText();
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
    case "ReadingPdfs":
      return readingPdfsText();
    case "Cut":
      return cutsText(line.cuts);
  }
}

function cutText(cut: SearchCut): string {
  switch (cut.cause) {
    case "terms":
      return m.search_view_index_cut_terms({
        terms: cut.terms,
        limit: cut.limit,
      });
    case "phrase":
      return m.search_view_index_cut_phrase({ limit: cut.limit });
    case "run":
      return m.search_view_index_cut_run({ limit: cut.limit });
    case "matches":
      return m.search_view_index_cut();
  }
}

const cutsText = (cuts: readonly SearchCut[]) => cuts.map(cutText).join(" ");

/** With no paper on the screen, nothing tells whether a match exists outside the part that the search read. */
const nothingCutText = (cuts: readonly SearchCut[]) =>
  cuts
    .map((cut) =>
      cut.cause === "matches" ? m.search_view_cut_unchecked() : cutText(cut),
    )
    .join(" ");

const ALL_KINDS: readonly SearchKind[] = [...SEARCH_KINDS, PAGE_KIND];

/**
 * The mark of each count that the view shows of an answer: + (true) when the true number is the count or more. Each index that the count read takes the reading of countAtLeast, the rule of the counts of the engine: + only when each of them is Ready, does not update and is cut by its window alone, and one of them is cut. A count of any other answer has no +: it counts what the view shows, and the line of the index says what that is.
 */
export function atLeast(
  shown: Shown,
  kinds: readonly SearchKind[] = ALL_KINDS,
): boolean {
  const read = searchIndexes(kinds);
  const readings = shownIndexes(shown)
    .filter(({ index }) => index !== "citations" && read.includes(index))
    .map(countAtLeast);
  return readings.includes(true) && !readings.includes(null);
}

/** The search has more terms or a longer phrase than the index reads, so its rows are those of the part that the index read. */
const readInPart = (shown: Shown) =>
  cutsOf(shownIndexes(shown), termsOf(shown)).some(
    ({ cause }) => cause !== "matches",
  );

interface KindCount {
  readonly kind: HitKind;
  readonly count: number | null;
  readonly atLeast: boolean;
}

/** A kind shows the count that the engine gives, with no number when it gives none, as while its index builds or updates. A count of 0 or more shows no number: the kinds of an index share one window, so another kind can fill it. */
export function kindCounts(
  shown: Shown | null,
  readsPdfs: boolean,
): readonly KindCount[] {
  return HIT_KINDS.filter(({ kind }) => readsPdfs || kind !== PAGE_KIND).map(
    ({ kind }) => {
      const found = shown?.search?.found?.[kind];
      return shown === null ||
        found === undefined ||
        (found.atLeast && found.count === 0)
        ? { kind, count: null, atLeast: false }
        : { kind, count: found.count, atLeast: atLeast(shown, [kind]) };
    },
  );
}

const updating = (shown: Shown) =>
  shownIndexes(shown).some(
    ({ state }) => state._tag === "Ready" && state.updating,
  );

/** The matches of an answer: the sum of the counts of its kinds when each index that a word of the search read has one, else the matches of its papers when the view shows each paper; null when it shows only a part of them, or while an index or the citations update. */
function matchTotal(shown: Shown): number | null {
  if (updating(shown)) return null;
  const counts = shown.search?.found ?? {};
  const found = Object.values(counts);
  const counted = shownIndexes(shown).every(
    ({ index }) =>
      index === "citations" ||
      ALL_KINDS.some(
        (kind) =>
          searchIndexes([kind]).includes(index) && counts[kind] !== undefined,
      ),
  );
  if (found.length > 0 && counted)
    return found.reduce((sum, { count }) => sum + count, 0);
  return shown.more
    ? null
    : shown.papers.reduce((sum, paper) => sum + paper.matchCount, 0);
}

export const countText = (count: number, lowerBound: boolean) =>
  lowerBound
    ? m.search_view_count_at_least({ count })
    : m.search_view_count({ count });

interface MoreHits {
  readonly show: number;
  /** The matches left, or null when the next read shows each one that the paper counts. */
  readonly left: Count | null;
}

export function moreHits(paper: Paper, lowerBound: boolean): MoreHits | null {
  const left = paper.matchCount - paper.listed;
  if (paper.exhausted || left <= 0) return null;
  const show = Math.min(left, MORE_HITS);
  return {
    show,
    left: show === left ? null : { count: left, atLeast: lowerBound },
  };
}

export const moreHitsText = ({ show, left }: MoreHits) =>
  left === null
    ? m.search_view_show_more({ count: show })
    : m.search_view_show_more_of({
        count: show,
        leftText: countText(left.count, left.atLeast),
      });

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

/** A page label with an en dash in each range of pages. */
const pageRange = (label: string) =>
  label.replaceAll(PAGE_RANGE, (found) => `${found[0]}–`);

export const pageText = (label: string) =>
  m.search_view_page({ page: pageRange(label) });

const indexesReady = (shown: Shown) =>
  shownIndexes(shown).every(
    ({ index, state }) =>
      state._tag === "Ready" ||
      (index === "pages" && state._tag === "Building"),
  );

interface Count {
  readonly count: number;
  readonly atLeast: boolean;
}

/** What the status for a screen reader says. */
type LiveStatus =
  | { readonly _tag: "Silent" }
  /** No count: that of a download changes with each batch, and each new text is spoken. */
  | { readonly _tag: "Downloading" }
  | { readonly _tag: "Nothing" }
  /** No count: that of a build changes with each slice, and each new text is spoken. */
  | { readonly _tag: "Building" }
  | {
      readonly _tag: "Index";
      readonly line: Exclude<IndexLine, { _tag: "Building" }>;
    }
  /** No paper, from a search that the index read in part. */
  | { readonly _tag: "Cut"; readonly cuts: readonly SearchCut[] }
  /** The papers of the part of the search that the index read. */
  | { readonly _tag: "Part"; readonly papers: Count }
  | {
      readonly _tag: "Found";
      readonly papers: Count;
      readonly matches: Count | null;
    };

/** Silent: the field is empty, or the line under it already says the failure. Null: the last status stays spoken. */
export function liveStatus(
  state: SearchViewState,
  unfinished = false,
  downloading = false,
): LiveStatus | null {
  if (downloading) return { _tag: "Downloading" };
  if (state._tag === "Empty" || failed(state)) return { _tag: "Silent" };
  if (state.shown?.ask !== state.ask) return null;
  if (state._tag === "Asking" && state.previewed) return null;
  const line = lineOf(state.shown);
  if (line?._tag === "Building") return { _tag: "Building" };
  const list = listShown(state, unfinished);
  switch (list._tag) {
    case "Help":
    case "Blank":
      if (line !== null) return { _tag: "Index", line };
      return unfinished ? null : { _tag: "Nothing" };
    case "NothingFound":
      return { _tag: "Nothing" };
    case "Cut":
      return { _tag: "Cut", cuts: list.cuts };
    case "Rows": {
      const { shown } = list;
      const mark = atLeast(shown);
      const papers = {
        count: shown.matched,
        atLeast: mark || shown.matchedAtLeast,
      };
      if (readInPart(shown)) return { _tag: "Part", papers };
      const matches = hasWords(shown.ask) ? matchTotal(shown) : null;
      return {
        _tag: "Found",
        papers,
        matches: matches === null ? null : { count: matches, atLeast: mark },
      };
    }
  }
}

export function liveText(status: LiveStatus): string {
  switch (status._tag) {
    case "Silent":
      return "";
    case "Downloading":
      return m.query_view_failure_library_loading();
    case "Nothing":
      return m.search_view_live_nothing();
    case "Building":
      return m.search_view_live_building();
    case "Index":
      return indexLineText(status.line);
    case "Cut":
      return m.search_view_live_cut({ reason: nothingCutText(status.cuts) });
    case "Part":
      return m.search_view_live_part(livePapers(status.papers));
    case "Found": {
      const papers = livePapers(status.papers);
      return status.matches === null
        ? m.search_view_live_papers(papers)
        : m.search_view_live_found({
            ...papers,
            matches: status.matches.count,
            matchesText: countText(
              status.matches.count,
              status.matches.atLeast,
            ),
          });
    }
  }
}

const livePapers = ({ count, atLeast }: Count) => ({
  papers: count,
  papersText: countText(count, atLeast),
});

type ListShown =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Blank" }
  | {
      readonly _tag: "Rows";
      readonly shown: Shown;
      readonly busy: boolean;
      /** The rows answer a text before this one, which failed. */
      readonly stale: boolean;
    }
  | {
      readonly _tag: "NothingFound";
      readonly shown: Shown;
      /** The answer is of a text before this one, which failed. */
      readonly stale: boolean;
    }
  /** An answer with no paper from a search that the index read in part: the part that it read has no paper, and the rest is unknown. */
  | {
      readonly _tag: "Cut";
      readonly shown: Shown;
      readonly cuts: readonly SearchCut[];
      readonly stale: boolean;
    };

const failed = (state: SearchViewState) =>
  state._tag === "Faulted" || state._tag === "Unread";

/** The answer whose counts the kind row shows: none while the rows of a failed text stay. */
export const countedShown = (state: SearchViewState): Shown | null =>
  failed(state) ? null : shownOf(state);

/** An answer with no paper says "nothing found" only when each index that the search read is ready, or is a page index that builds; else the index line is the whole answer. It says nothing while the value at the caret is unfinished, and until the answer to the text that finishes it, because the whole value can find papers that its typed part does not. */
export function listShown(
  state: SearchViewState,
  unfinished = false,
): ListShown {
  if (state._tag === "Empty") return { _tag: "Help" };
  const { shown } = state;
  if (shown === null) return { _tag: "Blank" };
  if (shown.papers.length === 0) {
    const justFinished =
      state._tag === "Asking" && shown.ask.inValue && !state.ask.inValue;
    if (unfinished || justFinished || !indexesReady(shown))
      return { _tag: "Blank" };
    const cuts = cutsOf(shownIndexes(shown), termsOf(shown));
    const stale = failed(state);
    return cuts.length === 0
      ? { _tag: "NothingFound", shown, stale }
      : { _tag: "Cut", shown, cuts, stale };
  }
  return {
    _tag: "Rows",
    shown,
    busy: state._tag === "Asking",
    stale: failed(state),
  };
}

export const offersAllKinds = ({ ask }: Shown) =>
  ask.kinds.length > 0 && hasWords(ask);

export const showsKinds = (state: SearchViewState) =>
  state._tag !== "Empty" && hasWords((state.shown ?? state).ask);

export function rowsCanComeFromPdfs(state: SearchViewState): boolean {
  const list = listShown(state);
  return (
    list._tag === "Rows" &&
    (hasWords(list.shown.ask) ||
      shownIndexes(list.shown).some(({ index }) => index === "citations"))
  );
}

/** What an answer with no paper says: nothing matches, or the part that the index read has no paper. */
export const emptyAnswerText = (
  list: Extract<ListShown, { readonly _tag: "NothingFound" | "Cut" }>,
) =>
  list._tag === "Cut"
    ? { title: m.search_view_cut_nothing(), hint: nothingCutText(list.cuts) }
    : {
        title: m.search_view_nothing(),
        hint: shortWordHint(list.shown.search) ?? m.search_view_nothing_hint(),
      };

export function readingOf(state: SearchViewState): SearchReading | null {
  const shown = state._tag === "Empty" ? null : state.shown;
  return shown?.search ? { text: shown.ask.typed, search: shown.search } : null;
}

export const faultOf = (state: SearchViewState): SearchFault | null =>
  state._tag === "Faulted" ? state.fault : null;

/** What the online library says until its first download is complete. No read has an answer before that. */
interface FirstDownload {
  readonly text: string;
  readonly syncing: boolean;
}

type FieldLine =
  | { readonly _tag: "Downloading"; readonly download: FirstDownload }
  | { readonly _tag: "Failed"; readonly code: Diagnostic["code"] }
  | { readonly _tag: "Index"; readonly line: IndexLine };

/** The line under the field: the first download of the library, else the failure of a read, else the state of the indexes, except a cut that the list already says. */
export function fieldLine(
  state: SearchViewState,
  download: FirstDownload | null = null,
): FieldLine | null {
  if (download !== null) return { _tag: "Downloading", download };
  if (state._tag === "Unread") return { _tag: "Failed", code: state.code };
  const line = lineOf(shownOf(state));
  if (line === null) return null;
  return line._tag === "Cut" && listShown(state)._tag === "Cut"
    ? null
    : { _tag: "Index", line };
}
