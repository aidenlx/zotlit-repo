import type { NoReading } from "#core/search-input/citations-text.ts";
import type { SearchCut } from "#worker/item-query/search-cut.ts";
import { Option, Schema } from "effect";

import { SEARCH_KINDS } from "@zotlit/item-query";
import type {
  QuerySearch,
  SearchIndexCoverage,
  SearchIndexState,
} from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { searchFold } from "@zotlit/shared/search-fold";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

import {
  needsPdfText,
  readingPdfsText,
} from "#core/search-input/citations-text.ts";
import { searchCut } from "#worker/item-query/search-cut.ts";

const WORD = /[\p{Alphabetic}\p{N}]/u;

export const SEARCH_COLUMNS = ["matches", "matchCount"] as const;
export type SearchColumn = (typeof SEARCH_COLUMNS)[number];

export const isSearchColumn = (path: string): path is SearchColumn =>
  (SEARCH_COLUMNS as readonly string[]).includes(path);

export function searchHasWord(search: string | undefined): boolean {
  return (
    search !== undefined &&
    parseSearch(search, SEARCH_KEYS)
      .terms.flat()
      .some((term) => !term.excluded && WORD.test(searchFold(term.text)))
  );
}

const ViewMatch = Schema.Struct({
  kind: Schema.String,
  field: Schema.String,
  pageLabel: Schema.optionalKey(Schema.String),
  snippet: Schema.String,
  ranges: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
});
export type ViewMatch = typeof ViewMatch.Type;

const decodeMatch = Schema.decodeUnknownOption(ViewMatch);

export function readMatches(value: unknown): readonly ViewMatch[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((match) => Option.toArray(decodeMatch(match)));
}

export interface MatchPart {
  readonly text: string;
  readonly marked: boolean;
}

export function matchParts({ snippet, ranges }: ViewMatch): MatchPart[] {
  const parts: MatchPart[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at)
      parts.push({ text: snippet.slice(at, start), marked: false });
    parts.push({ text: snippet.slice(start, end), marked: true });
    at = end;
  }
  if (at < snippet.length)
    parts.push({ text: snippet.slice(at), marked: false });
  return parts;
}

const KINDS: ReadonlySet<string> = new Set(SEARCH_KINDS);

const FIELD_PLACES = new Map<string, () => string>([
  ["title", m.query_view_match_title],
  ["shortTitle", m.query_view_match_short_title],
  ["creators", m.query_view_match_creators],
  ["venue", m.query_view_match_venue],
  ["year", m.query_view_match_year],
  ["text", m.query_view_match_annotation],
  ["comment", m.query_view_match_comment],
  ["abstract", m.query_view_match_abstract],
]);

export function matchPlace({ kind, field, pageLabel }: ViewMatch): string {
  const known = KINDS.has(kind) ? FIELD_PLACES.get(field) : undefined;
  const place = (known ?? m.query_view_match_other)();
  return pageLabel === undefined
    ? place
    : m.query_view_match_page({ place, page: pageLabel });
}

export type SearchCoverageKind =
  | "unavailable"
  | "building"
  | "cut"
  | "updating"
  | "unread-pdfs";

export type CoverageSetting = "read-pdfs" | "search-index";

export interface SearchCoverageNote {
  readonly kind: SearchCoverageKind;
  readonly text: string;
  readonly setting?: CoverageSetting;
}

type Coverage = Pick<
  SearchIndexCoverage,
  "index" | "state" | "cut" | "longPhrase" | "droppedTerms"
>;

type IndexKind = Exclude<SearchCoverageKind, "unread-pdfs">;

const COVERAGE_ORDER: readonly {
  readonly kind: IndexKind;
  readonly holds: (coverage: Coverage) => boolean;
}[] = [
  { kind: "unavailable", holds: ({ state }) => state._tag === "Unavailable" },
  { kind: "building", holds: ({ state }) => state._tag === "Building" },
  { kind: "cut", holds: ({ cut }) => cut },
  {
    kind: "updating",
    holds: ({ state }) => state._tag === "Ready" && state.updating,
  },
];

const unreadPdfsOf = (state: SearchIndexState): number =>
  state._tag === "Ready" ? (state.unreadPdfs ?? 0) : 0;

const UNREAD_PDFS_TEXT = {
  counts: {
    Off: m.query_view_citing_counts_unread_pdfs,
    NoReader: m.query_view_citing_counts_unread_pdfs_need_reader,
  },
  search: {
    Off: m.search_citations_unread_pdfs,
    NoReader: m.search_citations_unread_pdfs_need_reader,
  },
};

export function unreadPdfsNote(
  what: keyof typeof UNREAD_PDFS_TEXT,
  count: number,
  noReading: NoReading,
): SearchCoverageNote | null {
  if (count === 0 || noReading === null) return null;
  const setting = m.settings_search_read_pdfs_name();
  return {
    kind: "unread-pdfs",
    text: UNREAD_PDFS_TEXT[what][noReading]({ count, setting }),
    ...(noReading === "Off" && { setting: "read-pdfs" }),
  };
}

function indexNames(found: readonly Coverage[]): string {
  const names = new Set(found.map(({ index }) => index));
  if (names.size > 1) return m.query_view_search_index_all();
  return names.has("items")
    ? m.query_view_search_index_items()
    : m.query_view_search_index_units();
}

function cutText(cut: SearchCut, index: string): string {
  switch (cut.cause) {
    case "terms":
      return m.query_view_search_cut_terms({
        index,
        terms: cut.terms,
        limit: cut.limit,
      });
    case "phrase":
      return m.query_view_search_cut_phrase({ index, limit: cut.limit });
    case "matches":
      return m.query_view_search_cut_matches({ index });
  }
}

type Terms = QuerySearch["terms"];

export function shownCut(
  found: readonly Coverage[],
  terms: Terms,
): { readonly cut: SearchCut; readonly indexes: readonly Coverage[] } {
  const count = terms.flat().length;
  const cuts = found.flatMap((coverage) => {
    const cut = searchCut(coverage, count);
    return cut === null ? [] : [{ coverage, cut }];
  });
  const { cut } = cuts.find(({ cut }) => cut.cause !== "matches") ?? cuts[0]!;
  const same = cuts.filter((entry) => entry.cut.cause === cut.cause);
  return { cut, indexes: same.map(({ coverage }) => coverage) };
}

const citationsText = (found: Coverage): string => {
  if (found.state._tag !== "Unavailable") return readingPdfsText();
  return found.state.reason === "pdf-text"
    ? needsPdfText()
    : m.search_view_index_failed();
};

const namesSearchIndex = ({ index, state }: Coverage): boolean =>
  state._tag === "Unavailable" &&
  (index === "citations"
    ? state.reason !== "pdf-text"
    : state.reason === "index");

function coverageText(
  kind: IndexKind,
  found: readonly Coverage[],
  terms: Terms,
): string {
  const index = indexNames(found);
  switch (kind) {
    case "unavailable":
      return found.some(namesSearchIndex)
        ? m.query_view_search_unavailable_index({ index })
        : m.query_view_search_unavailable_component({ index });
    case "building": {
      let done = 0;
      let total = 0;
      for (const { state } of found)
        if (state._tag === "Building") {
          done += state.done;
          total += state.total;
        }
      return m.query_view_search_building({ index, done, total });
    }
    case "cut": {
      const { cut, indexes } = shownCut(found, terms);
      return cutText(cut, indexNames(indexes));
    }
    case "updating":
      return m.query_view_search_updating({ index });
  }
}

export function citingCountNote(
  state: SearchIndexState,
  noReading: NoReading,
): SearchCoverageNote | null {
  if (state._tag === "Unavailable")
    return state.reason === "pdf-text"
      ? {
          kind: "unavailable",
          text: m.query_view_citing_counts_no_pdf_text({
            setting: m.settings_search_read_pdfs_name(),
          }),
        }
      : {
          kind: "unavailable",
          text: m.search_view_index_failed(),
          setting: "search-index",
        };
  return state._tag === "Ready" && !state.updating
    ? unreadPdfsNote("counts", unreadPdfsOf(state), noReading)
    : { kind: "updating", text: m.query_view_citing_counts_reading_pdfs() };
}

export function searchCoverageNote({
  indexes,
  terms,
  noReading,
}: Pick<QuerySearch, "terms"> & {
  indexes: readonly Coverage[];
  noReading: NoReading;
}): SearchCoverageNote | null {
  for (const { kind, holds } of COVERAGE_ORDER) {
    const found = indexes.filter(holds);
    if (found.length === 0) continue;
    const citations = found.find(({ index }) => index === "citations");
    const words = found.filter((coverage) => coverage !== citations);
    const texts = [
      ...(words.length > 0 ? [coverageText(kind, words, terms)] : []),
      ...(citations ? [citationsText(citations)] : []),
    ];
    return {
      kind,
      text: texts.join(" "),
      ...(found.some(namesSearchIndex) && { setting: "search-index" }),
    };
  }
  const unread = indexes.reduce(
    (count, { state }) => count + unreadPdfsOf(state),
    0,
  );
  return unreadPdfsNote("search", unread, noReading);
}
