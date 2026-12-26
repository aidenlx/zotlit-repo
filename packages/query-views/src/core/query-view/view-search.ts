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
import { searchCuts, shownCuts } from "#worker/item-query/search-cut.ts";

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

const HOLDS: {
  readonly [Kind in IndexKind]: (coverage: Coverage) => boolean;
} = {
  unavailable: ({ state }) => state._tag === "Unavailable",
  building: ({ state }) => state._tag === "Building",
  cut: ({ cut }) => cut,
  updating: ({ state }) => state._tag === "Ready" && state.updating,
};

const COVERAGE_ORDER = [
  "unavailable",
  "building",
  "cut",
  "updating",
] as const satisfies readonly IndexKind[];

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

const INDEX_NAMES = {
  items: m.query_view_search_index_items,
  units: m.query_view_search_index_units,
  all: m.query_view_search_index_all,
};

function indexesOf(found: readonly Coverage[]): keyof typeof INDEX_NAMES {
  const names = new Set(found.map(({ index }) => index));
  if (names.size > 1) return "all";
  return names.has("items") ? "items" : "units";
}

const indexNames = (found: readonly Coverage[]): string =>
  INDEX_NAMES[indexesOf(found)]();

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
    case "run":
      return m.query_view_search_cut_run({ index, limit: cut.limit });
    case "matches":
      return m.query_view_search_cut_matches({ index });
  }
}

type Terms = QuerySearch["terms"];

type CoverageGap =
  | {
      readonly kind: "unavailable" | "updating";
      readonly indexes: readonly Coverage[];
    }
  | {
      readonly kind: "building";
      readonly index: Coverage;
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly kind: "cut";
      readonly cut: SearchCut;
      readonly indexes: readonly Coverage[];
    };

function cutGaps(indexes: readonly Coverage[], terms: Terms): CoverageGap[] {
  const cuts = indexes.flatMap((index) =>
    searchCuts(index, terms.flat()).map((cut) => ({ index, cut })),
  );
  return Map.groupBy(shownCuts(cuts), ({ cut }) => cut.cause)
    .values()
    .toArray()
    .map((same) => ({
      kind: "cut",
      cut: same[0]!.cut,
      indexes: same.map(({ index }) => index),
    }));
}

export function coverageGaps(
  kind: IndexKind,
  indexes: readonly Coverage[],
  terms: Terms,
): CoverageGap[] {
  const found = indexes.filter(HOLDS[kind]);
  switch (kind) {
    case "cut":
      return cutGaps(found, terms);
    case "updating":
      return found.length === 0 ? [] : [{ kind, indexes: found }];
    case "unavailable":
      return [
        ...(found.length === 0 ? [] : [{ kind, indexes: found }]),
        ...cutGaps(indexes, terms),
      ];
    case "building":
      return [
        ...found.flatMap((index): CoverageGap[] =>
          index.state._tag === "Building"
            ? [
                {
                  kind,
                  index,
                  done: index.state.done,
                  total: index.state.total,
                },
              ]
            : [],
        ),
        ...cutGaps(indexes, terms),
      ];
  }
}

function gapText(gap: CoverageGap): string {
  switch (gap.kind) {
    case "unavailable":
      return gap.indexes.some(namesSearchIndex)
        ? m.query_view_search_unavailable_index({
            index: indexNames(gap.indexes),
          })
        : m.query_view_search_unavailable_component({
            indexes: indexesOf(gap.indexes),
          });
    case "building":
      return m.query_view_search_building({
        index: indexNames([gap.index]),
        done: gap.done,
        total: gap.total,
      });
    case "cut":
      return cutText(gap.cut, indexNames(gap.indexes));
    case "updating":
      return m.query_view_search_updating({ index: indexNames(gap.indexes) });
  }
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
  const words = indexes.filter(({ index }) => index !== "citations");
  for (const kind of COVERAGE_ORDER) {
    const found = indexes.filter(HOLDS[kind]);
    if (found.length === 0) continue;
    const citations = found.find(({ index }) => index === "citations");
    const texts = [
      ...coverageGaps(kind, words, terms).map(gapText),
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
