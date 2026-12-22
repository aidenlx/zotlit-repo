import type {
  QueryViewGroup,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
  QueryViewValue,
} from "#worker/item-query/query-view.ts";

import type { MatchRange, SearchKind } from "@zotlit/item-query";
import {
  creatorLineOf,
  LITERAL_BYTES,
  PAGE_KIND,
  SEARCH_KINDS,
  searchHasWords,
} from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { Ask, Hit, Marked, Paper, PaperMeta, Shown } from "./model.ts";
import { readKinds, searchSort } from "./tables.ts";

export const PAPERS_PAGE = 30;
export const MORE_HITS = 20;
const FIRST_HITS = 3;

const PAPER_FIELDS = [
  "title",
  "creatorLine",
  "date.year",
  "attachments[].fileType",
] as const;
const MATCH_FIELDS = ["matches", "matchCount"] as const;
const ANNOTATION_FIELDS = [
  "type",
  "text",
  "comment",
  "color",
  "colorName",
  "pageLabel",
  "pageIndex",
  "attachment.indexedKey",
] as const;

interface RowMatch {
  readonly kind: SearchKind | "other";
  readonly key: string;
  readonly field: string;
  readonly pageLabel: string | null;
  readonly pageIndex: number | null;
  readonly marked: Marked;
}

const text = (value: QueryViewValue | undefined): string =>
  typeof value === "string" ? value : "";

const textOrNull = (value: QueryViewValue | undefined): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const numberOrNull = (value: QueryViewValue | undefined): number | null =>
  typeof value === "number" ? value : null;

const isRange = (value: QueryViewValue): value is MatchRange =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((offset) => typeof offset === "number");

const MATCH_KINDS: readonly SearchKind[] = [...SEARCH_KINDS, PAGE_KIND];

function readMatch(value: QueryViewValue): RowMatch | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const { kind, key, field, pageLabel, pageIndex, snippet, ranges } =
    value as Readonly<Record<string, QueryViewValue>>;
  if (
    typeof kind !== "string" ||
    typeof key !== "string" ||
    typeof field !== "string" ||
    typeof snippet !== "string" ||
    !Array.isArray(ranges)
  )
    return null;
  return {
    kind: MATCH_KINDS.find((known) => known === kind) ?? "other",
    key,
    field,
    pageLabel: textOrNull(pageLabel),
    pageIndex: numberOrNull(pageIndex),
    marked: { text: snippet, ranges: ranges.filter(isRange) },
  };
}

const isList = (
  value: QueryViewValue | undefined,
): value is readonly QueryViewValue[] => Array.isArray(value);

const matchesOf = (row: QueryViewRow): readonly RowMatch[] => {
  const value = row.values.matches;
  return isList(value) ? value.flatMap((match) => readMatch(match) ?? []) : [];
};

const groupOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.groupID ?? null;

/** The papers of the pages from `page` on, `pages` of them. */
export function papersRequest(
  ask: Ask,
  {
    page = 0,
    pages = 1,
    readsPdfs = false,
  }: {
    readonly page?: number;
    readonly pages?: number;
    readonly readsPdfs?: boolean;
  } = {},
): QueryViewRequest {
  const { spec } = searchSort(ask.sort);
  const words = searchHasWords(ask.text);
  return {
    from: "items",
    search: ask.text,
    fields: words ? [...PAPER_FIELDS, ...MATCH_FIELDS] : PAPER_FIELDS,
    ...(words && { searchKinds: readKinds(ask.kinds, readsPdfs) }),
    ...(spec.length > 0 && { sort: spec }),
    limit: PAPERS_PAGE * (page + pages),
    ...(page > 0 && { rowsFrom: PAPERS_PAGE * page }),
  };
}

export function annotationKeys(
  rows: readonly QueryViewRow[],
): readonly string[] {
  return rows.flatMap((row) =>
    matchesOf(row).flatMap((match) =>
      match.kind === "annotation"
        ? [formatIndexedKey(match.key, groupOf(row.indexedKey))]
        : [],
    ),
  );
}

/** The keys in lists that each stay inside the limit of one list of a filter: an answer that the view reads again holds the matches of each page that the person opened. */
function keyLists(keys: readonly string[]): readonly (readonly string[])[] {
  const lists: string[][] = [[]];
  let bytes = "[]".length;
  for (const key of keys) {
    const added = JSON.stringify(key).length + ",".length;
    if (bytes + added > LITERAL_BYTES) {
      lists.push([]);
      bytes = "[]".length;
    }
    lists.at(-1)!.push(key);
    bytes += added;
  }
  return lists;
}

const oneOf = (field: string, keys: readonly string[]) =>
  keyLists(keys)
    .map((list) => `${JSON.stringify(list)}.contains(${field})`)
    .join(" || ");

export function hitsRequest(keys: readonly string[]): QueryViewRequest {
  return {
    from: "annotations",
    filter: oneOf("indexedKey", keys),
    fields: ANNOTATION_FIELDS,
    limit: null,
  };
}

export function answerHitsRequest({
  rows = [],
  search,
}: Pick<QueryViewResult, "rows" | "search">): QueryViewRequest | null {
  if (search?.annotations === undefined || rows.length === 0) {
    const keys = annotationKeys(rows);
    return keys.length === 0 ? null : hitsRequest(keys);
  }
  const papers = rows.map(({ indexedKey }) => indexedKey);
  return {
    from: "annotations",
    filter: `(${oneOf("item.indexedKey", papers)}) && ${search.annotations}`,
    fields: ANNOTATION_FIELDS,
    group: "item.indexedKey",
    limit: FIRST_HITS,
  };
}

/** The first `count` hits of a paper: its annotations when the conditions choose annotations, else its matches. */
export function moreHitsRequest(
  { ask, search }: Pick<Shown, "ask" | "search">,
  paper: Paper,
  {
    count = paper.listed + MORE_HITS,
    readsPdfs = false,
  }: { readonly count?: number; readonly readsPdfs?: boolean } = {},
): QueryViewRequest {
  const key = JSON.stringify(paper.key);
  return search?.annotations === undefined
    ? {
        from: "items",
        search: ask.text,
        searchKinds: readKinds(ask.kinds, readsPdfs),
        filter: `indexedKey == ${key}`,
        fields: MATCH_FIELDS,
        matchesShown: count,
        limit: 1,
      }
    : {
        from: "annotations",
        filter: `item.indexedKey == ${key} && ${search.annotations}`,
        fields: ANNOTATION_FIELDS,
        limit: count,
      };
}

function annotationHit(
  key: string,
  values: QueryViewRow["values"],
  match: RowMatch | null,
): Hit | null {
  const attachmentKey = textOrNull(values["attachment.indexedKey"]);
  if (attachmentKey === null) return null;
  const whole = (field: "text" | "comment"): Marked =>
    match?.field === field
      ? match.marked
      : { text: text(values[field]), ranges: [] };
  return {
    kind: "annotation",
    key,
    type: text(values.type),
    color: textOrNull(values.color),
    colorName: textOrNull(values.colorName),
    text: whole("text"),
    comment: whole("comment"),
    pageLabel: textOrNull(values.pageLabel) ?? match?.pageLabel ?? null,
    pageIndex: numberOrNull(values.pageIndex),
    attachmentKey,
  };
}

function metaOf(values: QueryViewRow["values"]): PaperMeta {
  const line = creatorLineOf(values.creatorLine);
  const names = line?.shortNames.join(", ") ?? "";
  const creators = line?.etAl
    ? m.query_view_papers_more_creators({ names })
    : names;
  return {
    creators: creators === "" ? null : creators,
    year: numberOrNull(values["date.year"]),
  };
}

function titleOf(
  values: QueryViewRow["values"],
  matches: readonly RowMatch[],
): Marked {
  const title = text(values.title);
  const marked = matches.find(
    (match) =>
      match.kind === "item" &&
      match.field === "title" &&
      match.marked.text === title,
  );
  return marked?.marked ?? { text: title, ranges: [] };
}

function hitsOf(
  row: QueryViewRow,
  annotations: ReadonlyMap<string, QueryViewRow>,
): Pick<Paper, "hits" | "listed" | "matchCount" | "exhausted"> {
  const matches = matchesOf(row);
  const group = groupOf(row.indexedKey);
  const hits = matches.flatMap((match): Hit[] => {
    const key = formatIndexedKey(match.key, group);
    switch (match.kind) {
      case "item":
        return [];
      case "abstract":
        return [{ kind: "abstract", key, text: match.marked }];
      case "page": {
        const { pageLabel, pageIndex, marked } = match;
        return pageIndex === null
          ? []
          : [
              {
                kind: "page",
                key: `${key}#${pageIndex}`,
                text: marked,
                pageLabel,
                pageIndex,
                attachmentKey: key,
              },
            ];
      }
      // The view asks for no note (SHOWN_KINDS), so a note match comes only from an engine that does not narrow its kinds; it shows as a match, as a kind that the view does not know.
      case "note":
      case "other":
        return [{ kind: "match", key, text: match.marked }];
      case "annotation": {
        const annotation = annotations.get(key);
        const hit = annotation && annotationHit(key, annotation.values, match);
        return hit ? [hit] : [];
      }
    }
  });
  const matchCount = numberOrNull(row.values.matchCount) ?? 0;
  return {
    matchCount,
    // A passage that starts at the end of a page is a match of that page and of the next one.
    hits: [...new Map(hits.map((hit) => [hit.key, hit])).values()],
    listed: matches.length,
    exhausted: matches.length >= matchCount,
  };
}

function paperOf(
  row: QueryViewRow,
  annotations: ReadonlyMap<string, QueryViewRow>,
): Paper {
  const fileTypes = row.values["attachments[].fileType"];
  return {
    key: row.indexedKey,
    title: titleOf(row.values, matchesOf(row)),
    meta: metaOf(row.values),
    pdf: isList(fileTypes) && fileTypes.includes("pdf"),
    ...hitsOf(row, annotations),
  };
}

function withGroup(paper: Paper, group: QueryViewGroup | undefined): Paper {
  if (group === undefined) return paper;
  const { count, rows } = group;
  return {
    ...paper,
    matchCount: count,
    hits: rows.flatMap(
      ({ indexedKey, values }) => annotationHit(indexedKey, values, null) ?? [],
    ),
    listed: rows.length,
    exhausted: rows.length >= count,
  };
}

const rowsOf = (result: QueryViewResult): readonly QueryViewRow[] =>
  result.rows ?? result.groups.flatMap((group) => group.rows);

const byKeyOf = (annotations: QueryViewResult | null) =>
  new Map(
    (annotations ? rowsOf(annotations) : []).map((row) => [
      row.indexedKey,
      row,
    ]),
  );

export function readAnswer(
  ask: Ask,
  papers: QueryViewResult,
  annotations: QueryViewResult | null,
): Shown {
  const byKey = byKeyOf(annotations);
  const groups = new Map(
    annotations?.groups?.map((group) => [group.value, group]),
  );
  return {
    ask,
    papers: rowsOf(papers).map((row) =>
      withGroup(paperOf(row, byKey), groups.get(row.indexedKey)),
    ),
    search: papers.search ?? null,
    matched: papers.matchedCount,
    more: papers.truncated,
  };
}

export function withMorePapers(
  shown: Shown,
  page: QueryViewResult,
  annotations: QueryViewResult | null,
): Shown {
  const next = readAnswer(shown.ask, page, annotations);
  const listed = new Set(shown.papers.map((paper) => paper.key));
  return {
    ...next,
    papers: [
      ...shown.papers,
      ...next.papers.filter((paper) => !listed.has(paper.key)),
    ],
  };
}

interface MoreHitsRead {
  readonly paper: string;
  readonly asked: QueryViewRequest;
  readonly result: QueryViewResult;
  /** The annotations of the matches of the result. */
  readonly annotations: QueryViewResult | null;
}

export function withMoreHits(
  shown: Shown,
  { paper: paperKey, asked, result, annotations }: MoreHitsRead,
): Shown {
  const rows = rowsOf(result);
  const more = (paper: Paper): Partial<Paper> => {
    if (asked.matchesShown !== undefined) {
      const [row] = rows;
      return row === undefined
        ? { exhausted: true }
        : hitsOf(row, byKeyOf(annotations));
    }
    const hits = rows.flatMap(
      ({ indexedKey, values }) => annotationHit(indexedKey, values, null) ?? [],
    );
    return {
      hits,
      listed: rows.length,
      exhausted:
        rows.length >= paper.matchCount ||
        rows.length < (asked.limit ?? Number.POSITIVE_INFINITY),
    };
  };
  return {
    ...shown,
    papers: shown.papers.map((paper) =>
      paper.key === paperKey ? { ...paper, ...more(paper) } : paper,
    ),
  };
}

/** What a person opened in the rows of an Ask: the pages of papers, and the matches that each paper lists. */
export interface Opened {
  readonly pages: number;
  readonly hits: ReadonlyMap<string, number>;
}

export const openedOf = (shown: Shown): Opened => ({
  pages: Math.max(1, Math.ceil(shown.papers.length / PAPERS_PAGE)),
  hits: new Map(shown.papers.map((paper) => [paper.key, paper.listed])),
});

/** The reads that list again, in a new answer of the same Ask, the hits that Show more listed. */
export const hitsToReopen = (
  shown: Shown,
  { hits }: Opened,
  readsPdfs = false,
): readonly Pick<MoreHitsRead, "paper" | "asked">[] =>
  shown.papers.flatMap((paper) => {
    const count = hits.get(paper.key) ?? 0;
    return count > paper.listed
      ? [
          {
            paper: paper.key,
            asked: moreHitsRequest(shown, paper, { count, readsPdfs }),
          },
        ]
      : [];
  });
