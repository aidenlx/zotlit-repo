import type {
  QueryViewGroup,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
  QueryViewValue,
} from "#worker/item-query/query-view.ts";
import { Schema } from "effect";

import type { MatchRange, SearchKind } from "@zotlit/item-query";
import {
  annotationsOfItems,
  creatorLineOf,
  keyFilter,
  PAGE_KIND,
  SEARCH_KINDS,
} from "@zotlit/item-query";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { wholePage } from "@zotlit/shared/anchor";
import { PdfAnchorSchema } from "@zotlit/zotero-reads/contract/rpc.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { Ask, Hit, Marked, Paper, PaperMeta, Shown } from "./model.ts";
import { hasWords } from "./model.ts";
import type { HitKind, PdfPages } from "./tables.ts";
import { readKinds, searchSort } from "./tables.ts";

import { creatorsText } from "#core/creators-text.ts";

export const PAPERS_PAGE = 30;
export const MORE_HITS = 20;
const FIRST_HITS = 3;
const PAPERS_WITH_PAGE_TEXT = 8;

const PAPER_FIELDS = [
  "title",
  "itemType",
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
  readonly anchor: DurableAnchor<PdfLocator> | null;
  readonly isGarbled: boolean;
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

const isAnchor = Schema.is(PdfAnchorSchema);

const MATCH_KINDS: readonly SearchKind[] = [...SEARCH_KINDS, PAGE_KIND];

function readMatch(value: QueryViewValue): RowMatch | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const {
    kind,
    key,
    field,
    pageLabel,
    pageIndex,
    anchor,
    quality,
    snippet,
    ranges,
  } = value as Readonly<Record<string, QueryViewValue>>;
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
    anchor: isAnchor(anchor) ? anchor : null,
    isGarbled: quality === "broken-cmap",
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

const isFromCloud = (pdfPages: PdfPages) => typeof pdfPages === "object";

const kindsRead = (kinds: readonly HitKind[], pdfPages: PdfPages) => ({
  searchKinds: readKinds(kinds, pdfPages !== "none"),
  ...(isFromCloud(pdfPages) && { cloudPages: pdfPages }),
});

/** The papers of the pages from `page` on, `pages` of them. */
export function papersRequest(
  ask: Ask,
  {
    page = 0,
    pages = 1,
    pdfPages = "none",
    withPageText = PAPERS_WITH_PAGE_TEXT,
  }: {
    readonly page?: number;
    readonly pages?: number;
    readonly pdfPages?: PdfPages;
    readonly withPageText?: number;
  } = {},
): QueryViewRequest {
  const { spec } = searchSort(ask.sort);
  const words = hasWords(ask);
  return {
    from: "items",
    search: ask.search,
    fields: words ? [...PAPER_FIELDS, ...MATCH_FIELDS] : PAPER_FIELDS,
    ...(words && {
      ...kindsRead(ask.kinds, pdfPages),
      ...(!isFromCloud(pdfPages) && { rowsWithPageText: withPageText }),
    }),
    ...(spec.length > 0 && { sort: spec }),
    limit: PAPERS_PAGE * (page + pages),
    countMode: "at-least",
    ...(page > 0 && { rowsFrom: PAPERS_PAGE * page }),
  };
}

const isUnreadPage = (hit: Hit) => hit.kind === "page" && hit.text === null;

export const lacksPageText = ({ hits }: Paper) => hits.some(isUnreadPage);

export const pageTextsRequest = (
  { search }: Ask,
  papers: readonly string[],
): QueryViewRequest => ({
  from: "items",
  search,
  searchKinds: [PAGE_KIND],
  filter: keyFilter("indexedKey", papers),
  fields: ["matches"],
  limit: null,
});

export function withPageTexts(shown: Shown, result: QueryViewResult): Shown {
  const withoutFile = new Set(
    shown.papers.flatMap(({ hits }) =>
      hits.flatMap((hit) =>
        hit.kind === "page" && hit.isWithoutFile ? [hit.attachmentKey] : [],
      ),
    ),
  );
  const read = new Map(
    rowsOf(result).flatMap((row) =>
      hitsOf(row, new Map(), withoutFile).hits.map((hit) => [hit.key, hit]),
    ),
  );
  const gains = ({ hits }: Paper) =>
    hits.some((hit) => isUnreadPage(hit) && read.has(hit.key));
  if (!shown.papers.some(gains)) return shown;
  return {
    ...shown,
    papers: shown.papers.map((paper) =>
      gains(paper)
        ? {
            ...paper,
            hits: paper.hits.map((hit) =>
              isUnreadPage(hit) ? (read.get(hit.key) ?? hit) : hit,
            ),
          }
        : paper,
    ),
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

export const pagePdfKeys = (rows: readonly QueryViewRow[]): readonly string[] =>
  rows.flatMap((row) =>
    matchesOf(row).flatMap((match) =>
      match.kind === PAGE_KIND
        ? [formatIndexedKey(match.key, groupOf(row.indexedKey))]
        : [],
    ),
  );

export function hitsRequest(keys: readonly string[]): QueryViewRequest {
  return {
    from: "annotations",
    filter: keyFilter("indexedKey", keys),
    fields: ANNOTATION_FIELDS,
    limit: null,
  };
}

const isStandalone = ({ values }: QueryViewRow) =>
  values.itemType === "attachment";

export function answerHitsRequests({
  rows = [],
  search,
}: Pick<QueryViewResult, "rows" | "search">): readonly QueryViewRequest[] {
  if (search?.annotations === undefined || rows.length === 0) {
    const keys = annotationKeys(rows);
    return keys.length === 0 ? [] : [hitsRequest(keys)];
  }
  const under = (
    group: string,
    listed: readonly QueryViewRow[],
  ): QueryViewRequest => ({
    from: "annotations",
    filter: `${keyFilter(
      group,
      listed.map(({ indexedKey }) => indexedKey),
    )} && ${search.annotations}`,
    fields: ANNOTATION_FIELDS,
    group,
    limit: FIRST_HITS,
  });
  const files = rows.filter(isStandalone);
  const papers = rows.filter((row) => !isStandalone(row));
  return [
    ...(papers.length > 0 ? [under("item.indexedKey", papers)] : []),
    ...(files.length > 0 ? [under("attachment.indexedKey", files)] : []),
  ];
}

export function joinHits(
  reads: readonly QueryViewResult[],
): QueryViewResult | null {
  const [first] = reads;
  if (first?.groups === undefined) return first ?? null;
  return { ...first, groups: reads.flatMap(({ groups = [] }) => groups) };
}

export function moreHitsRequest(
  { ask, search, pdfPages }: Pick<Shown, "ask" | "search" | "pdfPages">,
  paper: Paper,
  count = paper.hits.length + MORE_HITS,
): QueryViewRequest {
  return search?.annotations === undefined
    ? {
        from: "items",
        search: ask.search,
        ...kindsRead(ask.kinds, pdfPages),
        filter: `indexedKey == ${JSON.stringify(paper.key)}`,
        fields: MATCH_FIELDS,
        otherMatchesShown: count,
        limit: 1,
      }
    : {
        from: "annotations",
        filter: `${annotationsOfItems([paper.key])} && ${search.annotations}`,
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
  const creators = creatorsText(creatorLineOf(values.creatorLine));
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
  withoutFile: ReadonlySet<string>,
): Pick<
  Paper,
  "hits" | "listed" | "matchCount" | "matchCountAtLeast" | "exhausted"
> {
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
        const { pageLabel, pageIndex, marked, anchor, isGarbled } = match;
        return pageIndex === null
          ? []
          : [
              {
                kind: "page",
                key: `${key}#${pageIndex}`,
                text: anchor === null ? null : marked,
                pageLabel,
                pageIndex,
                attachmentKey: key,
                anchor: anchor ?? wholePage(pageIndex),
                isGarbled,
                isWithoutFile: withoutFile.has(key),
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
    matchCountAtLeast: row.matchCountAtLeast === true,
    hits,
    listed: matches.length,
    exhausted: matches.length >= matchCount,
  };
}

function paperOf(
  row: QueryViewRow,
  annotations: ReadonlyMap<string, QueryViewRow>,
  withoutFile: ReadonlySet<string>,
): Paper {
  const fileTypes = row.values["attachments[].fileType"];
  return {
    key: row.indexedKey,
    title: titleOf(row.values, matchesOf(row)),
    meta: metaOf(row.values),
    pdf: isList(fileTypes) && fileTypes.includes("pdf"),
    isStandalone: isStandalone(row),
    ...hitsOf(row, annotations, withoutFile),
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
  {
    annotations,
    pdfPages,
    withoutFile,
  }: {
    readonly annotations: QueryViewResult | null;
    readonly pdfPages: PdfPages;
    readonly withoutFile: ReadonlySet<string>;
  },
): Shown {
  const byKey = byKeyOf(annotations);
  const groups = new Map(
    annotations?.groups?.map((group) => [group.value, group]),
  );
  return {
    ask,
    papers: rowsOf(papers).map((row) =>
      withGroup(paperOf(row, byKey, withoutFile), groups.get(row.indexedKey)),
    ),
    pdfPages,
    search: papers.search ?? null,
    terms: papers.citationTerms ?? [],
    matched: papers.matchedCount,
    matchedAtLeast: papers.matchedAtLeast === true,
    more: papers.truncated,
  };
}

export function withMorePapers(
  shown: Shown,
  page: QueryViewResult,
  read: {
    readonly annotations: QueryViewResult | null;
    readonly withoutFile: ReadonlySet<string>;
  },
): Shown {
  const { ask, pdfPages } = shown;
  const next = readAnswer(ask, page, { ...read, pdfPages });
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
  readonly annotations: QueryViewResult | null;
  readonly withoutFile: ReadonlySet<string>;
}

export function withMoreHits(
  shown: Shown,
  { paper: paperKey, asked, result, annotations, withoutFile }: MoreHitsRead,
): Shown {
  const rows = rowsOf(result);
  const more = (paper: Paper): Partial<Paper> => {
    if (asked.otherMatchesShown !== undefined) {
      const [row] = rows;
      return row === undefined
        ? { exhausted: true }
        : hitsOf(row, byKeyOf(annotations), withoutFile);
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

export interface Opened {
  readonly paperPages: number;
  readonly withPageText: number;
  readonly listedHits: ReadonlyMap<string, number>;
  readonly pdfPages: PdfPages;
}

export const openedOf = (shown: Shown): Opened => ({
  paperPages: Math.max(1, Math.ceil(shown.papers.length / PAPERS_PAGE)),
  withPageText: Math.max(
    PAPERS_WITH_PAGE_TEXT,
    1 +
      shown.papers.findLastIndex(({ hits }) =>
        hits.some((hit) => hit.kind === "page" && hit.text !== null),
      ),
  ),
  listedHits: new Map(
    shown.papers.map((paper) => [paper.key, paper.hits.length]),
  ),
  pdfPages: shown.pdfPages,
});

/** The reads that list again, in a new answer of the same Ask, the hits that Show more listed. */
export const hitsToReopen = (
  shown: Shown,
  { listedHits }: Pick<Opened, "listedHits">,
): readonly Pick<MoreHitsRead, "paper" | "asked">[] =>
  shown.papers.flatMap((paper) => {
    const count = listedHits.get(paper.key) ?? 0;
    return count > paper.hits.length
      ? [
          {
            paper: paper.key,
            asked: moreHitsRequest(shown, paper, count),
          },
        ]
      : [];
  });
