import type {
  DurableAnchor,
  PageQualityStatus,
  PdfLocator,
} from "@zotlit/shared/anchor";
import { wholePage } from "@zotlit/shared/anchor";
import { passageAnchor } from "@zotlit/shared/passage";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchGroup } from "@zotlit/shared/search-string";

import type {
  FieldMarks,
  MatchRange,
  PageOfText,
  SearchField,
  SearchHit,
  SearchKind,
  UnitMarks,
} from "./search.ts";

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
  /** For a page only. Counts from 0. */
  readonly pageIndex?: number;
  /** For a page only: the found words of the snippet, with the words around them when they are short, as a place in the PDF. Its `exact` is empty when nothing is marked. Absent when the search did not read the page (`ItemQueryRequest.rowsWithPageText`). */
  readonly anchor?: DurableAnchor<PdfLocator>;
  /** For a page only: why its text is not what the page prints. */
  readonly quality?: Exclude<PageQualityStatus, "read">;
  /** The stored text of the field, cut around its first range when it is longer than {@link SNIPPET_LENGTH}, with "…" at each side that is cut and no part of another range. */
  readonly snippet: string;
  /** UTF-16 offsets in the snippet. */
  readonly ranges: readonly MatchRange[];
};

export interface RowSearch {
  readonly matches: readonly RowMatch[];
  readonly matchCount: number;
  readonly matchCountAtLeast: boolean;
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

export const NO_MARKS: UnitMarks = { pageLabel: null, fields: [] };

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

const splitsPair = (text: string, at: number) =>
  isHighSurrogate(text.charCodeAt(at - 1)) &&
  isLowSurrogate(text.charCodeAt(at));

type MarkedText = Pick<FieldMarks, "text" | "ranges">;

function windowAt({ text, ranges }: MarkedText, first: number): MatchRange {
  if (text.length <= SNIPPET_LENGTH) return [0, text.length];
  const from = Math.min(
    Math.max(first - SNIPPET_LEAD, 0),
    text.length - SNIPPET_LENGTH,
  );
  const to = from + SNIPPET_LENGTH;
  const splitRange = (at: number) =>
    ranges.find(
      ([rangeStart, rangeEnd]) =>
        rangeStart !== first && rangeStart < at && at < rangeEnd,
    );
  return [
    splitRange(from)?.[1] ?? (splitsPair(text, from) ? from + 1 : from),
    splitRange(to)?.[0] ?? (splitsPair(text, to) ? to - 1 : to),
  ];
}

const rangesIn = (
  ranges: readonly MatchRange[],
  [start, end]: MatchRange,
): MatchRange[] =>
  ranges.flatMap(([rangeStart, rangeEnd]): MatchRange[] => {
    const shownStart = Math.max(rangeStart, start);
    const shownEnd = Math.min(rangeEnd, end);
    return shownStart < shownEnd ? [[shownStart, shownEnd]] : [];
  });

function snippetOf(
  marks: MarkedText,
  first = marks.ranges[0]?.[0] ?? 0,
): Pick<RowMatch, "snippet" | "ranges"> {
  const { text, ranges } = marks;
  const window = windowAt(marks, first);
  const [start, end] = window;
  const before = start > 0 ? CUT : "";
  const after = end < text.length ? CUT : "";
  const shift = before.length - start;
  return {
    snippet: before + text.slice(start, end) + after,
    ranges: rangesIn(ranges, window).map(([from, to]): MatchRange => [
      from + shift,
      to + shift,
    ]),
  };
}

interface MarkedWords {
  readonly start: number;
  readonly end: number;
  readonly words: readonly string[];
}

function markedWords(
  { text, ranges }: MarkedText,
  terms: readonly SearchGroup[],
): MarkedWords[] {
  const words = terms.flat().map((term) => searchFold(term.text));
  return ranges.map(([start, end]) => {
    const mark = searchFold(text.slice(start, end));
    return { start, end, words: words.filter((word) => mark.includes(word)) };
  });
}

/** The words of a search are often far apart on a page. */
function startWithMostWords(
  marked: readonly MarkedWords[],
): number | undefined {
  let best:
    | {
        readonly start: number;
        readonly words: number;
        readonly letters: number;
      }
    | undefined;
  for (const { start: from } of marked) {
    const shown = marked.filter(
      ({ start, end }) =>
        start >= from && end <= from + SNIPPET_LENGTH - SNIPPET_LEAD,
    );
    const words = new Set(shown.flatMap((mark) => mark.words)).size;
    const letters = shown.reduce((sum, { start, end }) => sum + end - start, 0);
    if (
      best === undefined ||
      words > best.words ||
      (words === best.words && letters > best.letters)
    )
      best = { start: from, words, letters };
  }
  return best?.start;
}

/** The shortest part of the text with each word of the marks one time. */
function onceEach(marked: readonly MarkedWords[]): MatchRange {
  const wanted = new Set(marked.flatMap(({ words }) => words)).size;
  let best: MatchRange = [marked[0]!.start, marked.at(-1)!.end];
  for (const [at, { start }] of marked.entries()) {
    const seen = new Set<string>();
    const last = marked.slice(at).find(({ words }) => {
      for (const word of words) seen.add(word);
      return seen.size === wanted;
    });
    if (last === undefined) break;
    if (last.end - start < best[1] - best[0]) best = [start, last.end];
  }
  return best;
}

const LINE_BREAKS = /\s*\n\s*/g;

function collapseLineBreaks({ text, ranges }: MarkedText): MarkedText {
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

function snippetOfField(marks: FieldMarks, terms: readonly SearchGroup[]) {
  switch (marks.field) {
    case "note":
      return snippetOf(collapseLineBreaks(marks));
    case "page":
      return snippetOf(marks, startWithMostWords(markedWords(marks, terms)));
    default:
      return snippetOf(marks);
  }
}

function pageAnchor(
  pageIndex: number,
  marks: MarkedText,
  { page, terms }: { page: PageOfText; terms: readonly SearchGroup[] },
): DurableAnchor<PdfLocator> {
  const marked = markedWords(marks, terms);
  const [shownStart, shownEnd] = windowAt(
    marks,
    startWithMostWords(marked) ?? 0,
  );
  const shown = marked.filter(
    ({ start }) => start >= shownStart && start < shownEnd,
  );
  const first = shown[0]?.start;
  if (first === undefined) return wholePage(pageIndex);
  const { md5, end, rest, leftOut, nearbyKey, sentences } = page;
  const words = onceEach(
    shown.filter(({ start }) => first > end || start < end),
  );
  return passageAnchor(
    {
      md5,
      pageIndex,
      text: marks.text + rest,
      pageEnd: end,
      leftOut,
      nearbyKey,
    },
    { words, sentences },
  );
}

/** `marks` is null for a hit whose text is not read. */
export function rowMatch(
  hit: SearchHit,
  marks: UnitMarks | null,
  terms: readonly SearchGroup[] = [],
): RowMatch {
  const { pageIndex } = hit;
  const { pageLabel, fields, page, excerpt } = marks ?? NO_MARKS;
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
    ...(pageIndex !== undefined && {
      pageIndex,
      ...(marks !== null && {
        anchor:
          chosen && page
            ? pageAnchor(pageIndex, chosen, { page, terms })
            : wholePage(pageIndex),
        ...(page && page.quality !== "read" && { quality: page.quality }),
      }),
    }),
    ...(chosen ? snippetOfField(chosen, terms) : { snippet: "", ranges: [] }),
    ...excerpt,
  };
}
