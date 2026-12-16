import { Option, Schema } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { searchFold } from "@zotlit/shared/search-fold";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";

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

const MatchField = Schema.Literals([
  "title",
  "shortTitle",
  "creators",
  "venue",
  "year",
  "text",
  "comment",
  "abstract",
]);

const ViewMatch = Schema.Struct({
  kind: Schema.Literals(["item", "annotation", "abstract"]),
  field: MatchField,
  pageLabel: Schema.optionalKey(Schema.String),
  snippet: Schema.String,
  ranges: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
});
export type ViewMatch = typeof ViewMatch.Type;

const decodeMatches = Schema.decodeUnknownOption(Schema.Array(ViewMatch));

export function readMatches(value: unknown): readonly ViewMatch[] | null {
  return Option.getOrNull(decodeMatches(value));
}

export interface MatchPart {
  readonly text: string;
  readonly marked: boolean;
}

export function matchParts({ snippet, ranges }: ViewMatch): MatchPart[] {
  const parts: MatchPart[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    const from = Math.max(start, at);
    const to = Math.min(end, snippet.length);
    if (from >= to) continue;
    if (from > at) parts.push({ text: snippet.slice(at, from), marked: false });
    parts.push({ text: snippet.slice(from, to), marked: true });
    at = to;
  }
  if (at < snippet.length)
    parts.push({ text: snippet.slice(at), marked: false });
  return parts;
}

const FIELD_PLACES: Readonly<Record<ViewMatch["field"], () => string>> = {
  title: m.query_view_match_title,
  shortTitle: m.query_view_match_short_title,
  creators: m.query_view_match_creators,
  venue: m.query_view_match_venue,
  year: m.query_view_match_year,
  text: m.query_view_match_annotation,
  comment: m.query_view_match_comment,
  abstract: m.query_view_match_abstract,
};

export function matchPlace({ field, pageLabel }: ViewMatch): string {
  const place = FIELD_PLACES[field]();
  return pageLabel === undefined
    ? place
    : m.query_view_match_page({ place, page: pageLabel });
}
