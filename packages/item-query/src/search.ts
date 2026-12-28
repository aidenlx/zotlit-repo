import type { Effect } from "effect";
import { Context } from "effect";

import type { HitCondition } from "@zotlit/db/search";
import type {
  DurableAnchor,
  PageQualityStatus,
  PdfLocator,
} from "@zotlit/shared/anchor";
import type { LeftOutLine } from "@zotlit/shared/anchor-quote";
import type { SearchGroup, SearchKey } from "@zotlit/shared/search-string";

import type { FilterNode } from "./filter-plan.ts";

export type { HitCondition };

/** The kinds that a search reads when its request names none, in the order of their hits (a short word changes it: `SearchPort.find`). */
export const SEARCH_KINDS = ["item", "annotation", "note", "abstract"] as const;

/** A search reads it only when the request names it. Its hits come after those of the other kinds, but before all inside hits (`SearchHit.inside`). Its own inside hits come last. */
export const PAGE_KIND = "page";

export type SearchKind = (typeof SEARCH_KINDS)[number] | typeof PAGE_KIND;

export const SEARCH_KEY_LEVELS: Readonly<
  Record<SearchKey, "paper" | "annotation" | "paper-or-annotation">
> = {
  tag: "paper-or-annotation",
  author: "paper",
  year: "paper",
  type: "paper",
  collection: "paper",
  color: "annotation",
  cites: "paper",
  citedby: "paper",
};

export interface SearchHit {
  readonly kind: SearchKind;
  readonly key: string;
  readonly libraryID: number;
  readonly itemID: number;
  readonly attachmentID: number | null;
  readonly parentItemID: number;
  /** For a page hit only, from 0. Its `itemID` is the attachment. */
  readonly pageIndex?: number;
  /** On the best page hit of a file, and on its first inside page hit: the number of the other pages that match in the same way and are no hits, because the request shows fewer. */
  readonly unlisted?: number;
  /** For a page hit only: the file has more matching pages that no read can give. `unlisted` does not count them. */
  readonly cutInFile?: true;
  /** At least one word of the search matches this unit only by letters inside a longer word ("etwork" in "network"). These hits come after all others. */
  readonly inside?: true;
}

export type SearchIndexState =
  | {
      readonly _tag: "Ready";
      /** True: this index can lack changes of its source, because the source writes them now or because the last update of the index failed. A later read can find more. */
      readonly updating: boolean;
      /** Only of the citations, while the reading of PDFs is off: the PDFs of the libraries that are on this computer and have no text yet. Each can have more citations. Absent: none. */
      readonly unreadPdfs?: number;
    }
  | { readonly _tag: "Building"; readonly done: number; readonly total: number }
  | {
      readonly _tag: "Unavailable";
      /** `pdf-text`: the source keeps no text of the PDFs, so nothing here can find a citation. */
      readonly reason:
        | "search-tokenizer"
        | "sqlite-engine"
        | "index"
        | "pdf-text";
    };

export interface SearchIndexCoverage {
  readonly index: "items" | "units" | "pages" | "citations";
  readonly state: SearchIndexState;
  readonly cut: boolean;
  /** The index read only the first words of a phrase of the search, so its rows can differ from the rows of the whole phrase. */
  readonly longPhrase?: true;
  /** The search has more terms than the index reads, so the index read only the first terms, and its rows can differ from the rows of all the terms. */
  readonly droppedTerms?: true;
  /** The fewest letters of a word that also matches the start of longer words in this index. Present only when a word of the search is too short to match each longer word that holds it (`UnitQuery.hasShortWord`). */
  readonly wordStartLetters?: number;
  /** Only of the pages, while the reading of PDFs is off: how many PDFs it read before. The index has the pages of no other PDF. */
  readonly pdfsReadBefore?: number;
}

export type SearchIndex = SearchIndexCoverage["index"];

type WordIndex = Exclude<SearchIndex, "citations">;

const COUNTED_COVERAGE: ReadonlySet<string> = new Set([
  "index",
  "state",
  "cut",
  "wordStartLetters",
  "pdfsReadBefore",
]);

/**
 * How a count of the matches that a search read from an index with this coverage reads: exact (false), or the true number is the count or more (true), or neither (null). Only a Ready index that does not update gives a count, and a cut of its window alone makes it a lower bound. It is an allow-list: a coverage with a key that it does not name, such as longPhrase or droppedTerms, or with another state gives null.
 */
export function countAtLeast(coverage: SearchIndexCoverage): boolean | null {
  if (Object.keys(coverage).some((key) => !COUNTED_COVERAGE.has(key)))
    return null;
  const { state, cut } = coverage;
  return state._tag === "Ready" && !state.updating ? cut : null;
}

const INDEX_OF_KIND: Readonly<Record<SearchKind, WordIndex>> = {
  item: "items",
  annotation: "units",
  note: "units",
  abstract: "units",
  page: "pages",
};

export function searchIndexes(kinds: readonly SearchKind[]): WordIndex[] {
  return (["items", "units", "pages"] as const).filter((index) =>
    kinds.some((kind) => INDEX_OF_KIND[kind] === index),
  );
}

export const foundNothing = (
  kinds: readonly SearchKind[],
  state: SearchIndexState,
): FoundUnits => ({
  hits: [],
  indexes: searchIndexes(kinds).map((index) => ({ index, state, cut: false })),
  next: null,
});

export interface SearchCondition {
  readonly key: SearchKey;
  /** The value as the search text gives it. */
  readonly value: string;
  readonly excluded: boolean;
  /** No Target Library has a tag, a collection, a type or a color of this name, or a paper with this citation key or item key. */
  readonly unknown?: true;
  /** For `citedby`: why the papers of the value give none of the papers that they cite. */
  readonly unread?: UnreadPaper;
  /** For `cites` and `citedby`: the titles of the papers of the value. */
  readonly titles?: readonly string[];
}

export type SearchHint =
  /** A word of the search that the full filter reads as an operator. */
  | {
      readonly kind: "operator";
      readonly text: "AND" | "NOT" | "|" | "||" | "&&";
    }
  /** An OR with no term on one side, which the search reads as nothing. */
  | { readonly kind: "skipped"; readonly text: "OR" };

export interface QuerySearch {
  /** The groups of words of the search, with or without - before them, and without the words that join the names of a citation, such as "et al.". */
  readonly terms: readonly SearchGroup[];
  /** The groups of conditions. The positive conditions of year are one group, and so are those of type and those of color. */
  readonly conditions: readonly SearchGroup<SearchCondition>[];
  /** The Filter Expression of the conditions, its parts joined with &&, or null. A condition on the match is a part that reads match. */
  readonly filter: string | null;
  /** The filter for from=annotations of the annotations that meet all conditions, at least one color or tag on the annotation itself and not only on its paper. Absent with a word, on Annotations, or with no color or tag that is not excluded. */
  readonly annotations?: string;
  /** The words, or null when the search has no word. The request with this search and with filter in its filter gives the same rows and matches, but on Items for a `cites` or `citedby` without -: only the search gives one row for a paper that Zotero has more than once. */
  readonly rest: string | null;
  readonly hints: readonly SearchHint[];
  /** The coverage of each index that a word of the search read, then that of the citations for a search with `cites` or `citedby`. */
  readonly indexes: readonly SearchIndexCoverage[];
  /**
   * For each kind of unit that the search read, the count of its matches on the rows of the search for which the filter holds, as matchCount counts them, also on the rows past the limit, in the windows of the index that the search read. The kind has a count only when its index is Ready and not updating, with no dropped term and no long phrase. The count is a lower bound (atLeast true) when the index is cut or a hit of these rows has `cutInFile`, and exact in each other case. None for a search with no word.
   */
  readonly found?: Partial<Record<SearchKind, FoundCount>>;
}

export interface FoundCount {
  readonly count: number;
  /** True: the true number is this count or more. */
  readonly atLeast: boolean;
}

export interface DatasetSearch {
  readonly row: (hit: SearchHit) => number | null;
  /** The condition as the paper of a row reads it, or null when it does not read the paper alone. */
  readonly paperCondition: (
    node: FilterNode<never>,
  ) => FilterNode<never> | null;
}

/** For each index that has matches that a read did not reach: where the next read of the index starts. */
export interface SearchCursor {
  readonly items?: number;
  readonly units?: number;
}

export const matchesOfHit = ({ unlisted = 0 }: SearchHit): number =>
  1 + unlisted;

export interface FoundUnits {
  readonly hits: readonly SearchHit[];
  readonly indexes: readonly SearchIndexCoverage[];
  readonly next: SearchCursor | null;
}

export interface SearchRequest {
  readonly terms: readonly SearchGroup[];
  readonly kinds: readonly SearchKind[];
  readonly libraryIDs: readonly number[];
  /** The port tests it on each hit after the ranked read of the index, never in that read. */
  readonly hit: HitCondition | null;
  /** The item IDs of a small set of papers that has the paper of each row that the search can give. The port reads each match of these papers from an index that is Ready, with no window, and gives no cursor for it. */
  readonly within?: readonly number[];
  /** The port can stop at this number of page hits for a file and count its other pages (`unlisted`). Absent: each page is a hit. */
  readonly otherMatchesShown?: number;
  /** The caller reads no hit after this number, so the port can leave out page hits after it. The coverage stays that of all hits. */
  readonly most?: number;
}

export interface NewestPapersRequest {
  readonly field: "dateAdded" | "dateModified";
  readonly limit: number;
}

export interface PaperNamesRequest {
  readonly libraryID: number;
  readonly names: readonly string[];
}

/** A text of a search unit: item: title, shortTitle, creators, venue, year; annotation: text, comment; note: note, the text of a child note with no markup; abstract: abstract; page: page. */
export type SearchField =
  | "title"
  | "shortTitle"
  | "creators"
  | "venue"
  | "year"
  | "text"
  | "comment"
  | "abstract"
  | "note"
  | "page";

export type MatchRange = readonly [start: number, end: number];

export interface FieldMarks {
  readonly field: SearchField;
  /** The whole stored text of the field. */
  readonly text: string;
  /** The UTF-16 offsets in the text of what the terms match, in order, with no overlap. */
  readonly ranges: readonly MatchRange[];
}

export interface UnitMarks {
  readonly pageLabel: string | null;
  /** Each field of the unit that has text, with or without ranges. */
  readonly fields: readonly FieldMarks[];
  readonly page?: PageOfText;
  /** Stands for `fields` and `page` when another host has the text. */
  readonly excerpt?: PageExcerpt;
}

export interface PageExcerpt {
  readonly snippet: string;
  /** UTF-16 offsets in the snippet. */
  readonly ranges: readonly MatchRange[];
  readonly anchor: DurableAnchor<PdfLocator>;
}

export interface PageOfText {
  readonly quality: PageQualityStatus;
  /** Of the PDF that the text comes from. */
  readonly md5: string;
  /** Where the page ends in the text of its field. The next page starts one character after it. */
  readonly end: number;
  /** The sentences with a match, in order, as offsets in the text of the field and then `rest`. */
  readonly sentences: readonly MatchRange[];
  /** What follows the text of the field on the next page. Empty when no match goes on there. */
  readonly rest: string;
  readonly leftOut: readonly LeftOutLine[];
  /** The `foldedKey` of the page and the pages around it. The context of a link grows until its text is one time there. */
  readonly nearby: string;
}

export interface MarksRequest {
  readonly terms: readonly SearchGroup[];
  readonly units: readonly Pick<
    SearchHit,
    "kind" | "itemID" | "key" | "libraryID" | "pageIndex"
  >[];
}

/** Why ZotLit cannot tell what a paper cites: the paper has no PDF, or ZotLit has read no text in its PDFs. */
export type UnreadPaper = "no-pdf" | "no-text";

/** The indexed keys of the items of one paper. Items with one DOI, or with a PDF of one text, are one paper. */
export type PaperItems = readonly string[];

/** For each item, by indexed key, the key that stands for its paper: one of the items of the paper, the same for all of them. */
export function paperOfItems(
  papers: Iterable<PaperItems>,
): ReadonlyMap<string, string> {
  const paperOf = new Map<string, string>();
  for (const items of papers) {
    const paper = paperOf.get(items[0]!) ?? items[0]!;
    for (const item of items) paperOf.set(item, paper);
  }
  return paperOf;
}

export interface CitationsRequest {
  /** `citing`: the papers that cite the paper. `cited`: the papers that the paper cites. */
  readonly direction: "citing" | "cited";
  readonly papers: readonly string[];
  readonly libraryIDs: readonly number[];
}

export interface FoundCitations {
  /** For each paper of the request, the papers at the other end, each once. A paper with none has an empty list or no entry. */
  readonly papers: ReadonlyMap<string, readonly PaperItems[]>;
  readonly unread: ReadonlyMap<string, UnreadPaper>;
  readonly state: SearchIndexState;
}

export const noCitations = (state: SearchIndexState): FoundCitations => ({
  papers: new Map(),
  unread: new Map(),
  state,
});

export const NO_PDF_TEXT: SearchIndexState = {
  _tag: "Unavailable",
  reason: "pdf-text",
};

export interface SearchPort {
  /** The hits of the newest window of matches of each index, in the order of `SEARCH_KINDS` with the best of each kind first. For a search of one word, also from outside that window: the papers that hold the whole word or that the word names as a Zotero key or as the start of a citation key. For one word of at most `SHORT_WORD` letters that is common in the texts (`COMMON_WORD_SHARE`), the hits of each kind with the whole word come first, also from outside that window. The page index has no window for these hits: each PDF that matches gives its best pages. When no index has a next window, the inside hits (`SearchHit.inside`) follow, in the room that the other hits leave in the window. An index with more of them, or that did not look for them, says cut. */
  readonly find: (request: SearchRequest) => Effect.Effect<FoundUnits>;
  /** The hits of the next window of matches of each index of the cursor, and in the last window the inside hits. The inside hits and the coverage are of each index but the pages. */
  readonly findNext: (
    request: SearchRequest,
    cursor: SearchCursor,
  ) => Effect.Effect<FoundUnits>;
  /** Papers of the Library that include each paper with a creator of one of the names; null when the port cannot say it for a small number of papers. */
  readonly namedPapers: (
    request: PaperNamesRequest,
  ) => Effect.Effect<readonly number[] | null>;
  /** Of every Library, in the order of the field desc, then key. Null when the port cannot answer. Fewer papers than the limit means these are all of them. */
  readonly newestPapers: (
    request: NewestPapersRequest,
  ) => Effect.Effect<readonly Pick<SearchHit, "itemID" | "libraryID">[] | null>;
  readonly citations: (
    request: CitationsRequest,
  ) => Effect.Effect<FoundCitations>;
  /** The marks of each unit of the request, in its order. A unit that the port cannot read gives no field. */
  readonly marks: (
    request: MarksRequest,
  ) => Effect.Effect<readonly UnitMarks[]>;
}

export const ItemQuerySearch = Context.Reference<SearchPort | null>(
  "@zotlit/item-query/ItemQuerySearch",
  { defaultValue: () => null },
);
