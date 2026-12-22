import { Effect } from "effect";

import type { SearchSet } from "./search-set.ts";
import type {
  FieldMarks,
  MatchRange,
  SearchField,
  SearchHit,
  SearchKind,
  UnitMarks,
} from "./search.ts";
import { ItemQuerySearch } from "./search.ts";

export const MATCHES_SHOWN = 3;

/** The most UTF-16 units of a stored text in a snippet. */
export const SNIPPET_LENGTH = 200;

const SNIPPET_LEAD = 40;
const CUT = "…";

const SEARCH_COLUMNS = ["matches", "matchCount"] as const;
export type SearchColumn = (typeof SEARCH_COLUMNS)[number];

export const isSearchColumn = (text: string): text is SearchColumn =>
  (SEARCH_COLUMNS as readonly string[]).includes(text);

export const SEARCH_COLUMN_PREDICATES: Readonly<Record<SearchColumn, string>> =
  {
    matches: "tells where the search matched each row",
    matchCount: "is the number of matches of each row",
  };

type RowMatch = {
  readonly kind: SearchKind;
  /** The Zotero key of the matched item, annotation or note. */
  readonly key: string;
  readonly field: SearchField;
  readonly pageLabel?: string;
  /** For a page: its place in the PDF. */
  readonly pageIndex?: number;
  /** The stored text of the field, cut around its first range when it is longer than {@link SNIPPET_LENGTH}, with "…" at each side that is cut. */
  readonly snippet: string;
  /** UTF-16 offsets in the snippet. */
  readonly ranges: readonly MatchRange[];
};

export interface RowSearch {
  readonly matches: readonly RowMatch[];
  readonly matchCount: number;
}

/** The fields of each kind, in the order that chooses the field of a match. */
export const FIELD_ORDER: Readonly<Record<SearchKind, readonly SearchField[]>> =
  {
    item: ["title", "shortTitle", "creators", "venue", "year"],
    annotation: ["comment", "text"],
    note: ["note"],
    abstract: ["abstract"],
    page: ["page"],
  };

const NO_MARKS: UnitMarks = { pageLabel: null, fields: [] };

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

const splitsPair = (text: string, at: number) =>
  isHighSurrogate(text.charCodeAt(at - 1)) &&
  isLowSurrogate(text.charCodeAt(at));

function snippetOf(
  { text, ranges }: Pick<FieldMarks, "text" | "ranges">,
  first = ranges[0]?.[0] ?? 0,
): Pick<RowMatch, "snippet" | "ranges"> {
  if (text.length <= SNIPPET_LENGTH) return { snippet: text, ranges };
  const from = Math.min(
    Math.max(first - SNIPPET_LEAD, 0),
    text.length - SNIPPET_LENGTH,
  );
  const to = from + SNIPPET_LENGTH;
  const start = splitsPair(text, from) ? from + 1 : from;
  const end = splitsPair(text, to) ? to - 1 : to;
  const before = start > 0 ? CUT : "";
  const after = end < text.length ? CUT : "";
  const shift = before.length - start;
  return {
    snippet: before + text.slice(start, end) + after,
    ranges: ranges.flatMap(([rangeStart, rangeEnd]): MatchRange[] => {
      const shownStart = Math.max(rangeStart, start);
      const shownEnd = Math.min(rangeEnd, end);
      return shownStart < shownEnd
        ? [[shownStart + shift, shownEnd + shift]]
        : [];
    }),
  };
}

/** The start of the first range of the snippet that shows the most marked text: the words of a search are often far apart on a page. */
function densestStart(ranges: readonly MatchRange[]): number | undefined {
  const marked = (from: number) =>
    ranges.reduce(
      (sum, [start, end]) =>
        start >= from && end <= from + SNIPPET_LENGTH - SNIPPET_LEAD
          ? sum + end - start
          : sum,
      0,
    );
  let best: { readonly start: number; readonly marked: number } | undefined;
  for (const [start] of ranges) {
    const found = marked(start);
    if (best === undefined || found > best.marked)
      best = { start, marked: found };
  }
  return best?.start;
}

const LINE_BREAKS = /\s*\n\s*/g;

function collapseLineBreaks({
  text,
  ranges,
}: Pick<FieldMarks, "text" | "ranges">): Pick<FieldMarks, "text" | "ranges"> {
  const runs = Array.from(text.matchAll(LINE_BREAKS), ({ index, 0: run }) => {
    const end = index + run.length;
    return {
      start: index,
      end,
      kept: index === 0 || end === text.length ? "" : "\n",
    };
  });
  const place = (offset: number) => {
    let removed = 0;
    for (const { start, end, kept } of runs) {
      if (offset <= start) break;
      if (offset < end)
        return start - removed + Math.min(offset - start, kept.length);
      removed += end - start - kept.length;
    }
    return offset - removed;
  };
  let collapsed = "";
  let at = 0;
  for (const { start, end, kept } of runs) {
    collapsed += text.slice(at, start) + kept;
    at = end;
  }
  return {
    text: collapsed + text.slice(at),
    ranges: ranges.flatMap(([start, end]): MatchRange[] => {
      const from = place(start);
      const to = place(end);
      return from < to ? [[from, to]] : [];
    }),
  };
}

function snippetOfField(marks: FieldMarks) {
  switch (marks.field) {
    case "note":
      return snippetOf(collapseLineBreaks(marks));
    case "page":
      return snippetOf(marks, densestStart(marks.ranges));
    default:
      return snippetOf(marks);
  }
}

function rowMatch(
  hit: SearchHit,
  { pageLabel, pageIndex = hit.pageIndex, fields }: UnitMarks,
): RowMatch {
  const order = FIELD_ORDER[hit.kind];
  const own = order.flatMap((field) =>
    fields.filter((marks) => marks.field === field),
  );
  const chosen = own.find(({ ranges }) => ranges.length > 0) ?? own[0];
  return {
    kind: hit.kind,
    key: hit.key,
    field: chosen?.field ?? order[0]!,
    ...(pageLabel !== null && pageLabel !== "" ? { pageLabel } : {}),
    ...(pageIndex !== undefined && { pageIndex }),
    ...(chosen ? snippetOfField(chosen) : { snippet: "", ranges: [] }),
  };
}

/**
 * The search values of each row of a delivered chunk: the count of its hits, and its first `shownHits` hits with their marks. One marks() call reads the texts of the shown hits of the chunk.
 */
export const readRowSearches = Effect.fnUntraced(function* (
  search: SearchSet,
  itemIDs: readonly number[],
  shownHits: number,
) {
  const rows = itemIDs.map((itemID) => search.rows.get(itemID));
  const shown = rows.map((row) => row?.hits.slice(0, shownHits) ?? []);
  const units = shown.flat();
  const port = yield* ItemQuerySearch;
  const marks =
    port === null || units.length === 0
      ? []
      : yield* port.marks({
          terms: search.request.terms,
          units: units.map(({ kind, itemID, key, libraryID, pageIndex }) => ({
            kind,
            itemID,
            key,
            libraryID,
            ...(pageIndex !== undefined && { pageIndex }),
          })),
        });
  return yield* Effect.sync(() => {
    let place = 0;
    return rows.map((row, index): RowSearch => ({
      matchCount: row?.hits.length ?? 0,
      matches: shown[index]!.map((hit) =>
        rowMatch(hit, marks[place++] ?? NO_MARKS),
      ),
    }));
  });
});
