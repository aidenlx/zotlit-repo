import type { LibraryScope } from "#contract/library-scope.ts";
import type {
  ChangeEvent,
  CitationPair,
  CitationPlace,
  CitingPaper,
  CitingPaperCounts,
  DbUnavailable,
  LibraryPdf,
  PdfOutlineEntry,
  PdfPagesRequest,
  PdfTextFacts,
  PdfTextFile,
  PdfTextRecord,
  PdfWithText,
  ReadsConfig,
  UnoutlinedPdf,
} from "#contract/rpc.ts";
import type { Stream } from "effect";
import { Context, Effect, identity, Layer } from "effect";

import type {
  FileStamp,
  PdfCounts,
  PdfFileState,
  StoredPdfs,
} from "@zotlit/db/pdf-text";
import type {
  FoundUnits,
  MarksRequest,
  SearchPort,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";
import {
  foundNothing,
  NO_PDF_TEXT,
  noCitations,
  PAGE_KIND,
} from "@zotlit/item-query";
import type { LogicalPage } from "@zotlit/shared/document-view";

import type { Connection } from "./connection.ts";
import type { ItemSearch } from "./item-search.ts";

export class PdfTexts extends Context.Service<
  PdfTexts,
  {
    readonly library: Effect.Effect<
      readonly LibraryPdf[] | null,
      DbUnavailable
    >;
    readonly stopReading: Effect.Effect<void>;
    readonly stored: Effect.Effect<StoredPdfs | null, DbUnavailable>;
    readonly bytes: Effect.Effect<number, DbUnavailable>;
    readonly deleteAll: Effect.Effect<void, DbUnavailable>;
    readonly keep: (
      file: PdfTextFile,
      record: PdfTextRecord | undefined,
    ) => Effect.Effect<FileStamp | null, DbUnavailable>;
    readonly progress: (
      pdfs: readonly PdfFileState[],
    ) => Effect.Effect<PdfCounts | null, DbUnavailable>;
    /** Stops the index and citation steps: the query would wait for one each time it yields. */
    readonly whileQuery: <A, E, R>(
      query: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly find: (request: SearchRequest) => Effect.Effect<FoundUnits>;
    readonly marks: (
      request: MarksRequest,
    ) => Effect.Effect<readonly UnitMarks[]>;
    readonly facts: (
      itemID: number,
    ) => Effect.Effect<PdfTextFacts, DbUnavailable>;
    readonly outline: (
      itemID: number,
    ) => Effect.Effect<readonly PdfOutlineEntry[], DbUnavailable>;
    readonly unoutlined: (
      attachmentKey: string,
    ) => Effect.Effect<UnoutlinedPdf | null, DbUnavailable>;
    readonly storedMd5: (request: {
      readonly attachmentKey: string;
      readonly stamp: FileStamp;
    }) => Effect.Effect<string | null, DbUnavailable>;
    readonly withText: Effect.Effect<readonly PdfWithText[], DbUnavailable>;
    readonly recordParts: (
      textID: number,
    ) => Effect.Effect<readonly Uint8Array<ArrayBuffer>[], DbUnavailable>;
    readonly pages: (
      request: PdfPagesRequest,
    ) => Effect.Effect<readonly LogicalPage[], DbUnavailable>;
    readonly citingPaperCounts: (request: {
      readonly scope: LibraryScope | null;
      readonly papers: readonly string[];
    }) => Effect.Effect<CitingPaperCounts, DbUnavailable>;
    readonly citingPapers: (request: {
      readonly scope: LibraryScope | null;
      readonly paper: string;
    }) => Effect.Effect<readonly CitingPaper[], DbUnavailable>;
    readonly citationPlaces: (request: {
      readonly scope: LibraryScope | null;
      readonly pairs: readonly CitationPair[];
    }) => Effect.Effect<readonly (CitationPlace | null)[], DbUnavailable>;
    readonly citations: SearchPort["citations"];
    readonly changes?: Stream.Stream<ChangeEvent>;
    readonly configure: (config: ReadsConfig) => Effect.Effect<void>;
  }
>()("zotlit/zotero-reads/PdfTexts") {}

export type PdfTextsLayer = Layer.Layer<PdfTexts, never, Connection>;

export const NO_PAGE_MARKS: UnitMarks = { pageLabel: null, fields: [] };

export const NO_CITING_PAPERS: CitingPaperCounts = {
  counts: new Map(),
  settled: true,
  unreadPdfs: 0,
};

export const layerNoPdfTexts: PdfTextsLayer = Layer.succeed(PdfTexts)(
  PdfTexts.of({
    library: Effect.succeed(null),
    stopReading: Effect.void,
    stored: Effect.succeed(null),
    bytes: Effect.succeed(0),
    deleteAll: Effect.void,
    keep: Effect.fn("PdfTexts.none.keep")(() => Effect.succeed(null)),
    progress: Effect.fn("PdfTexts.none.progress")(() => Effect.succeed(null)),
    whileQuery: identity,
    find: Effect.fn("PdfTexts.none.find")(({ kinds }) =>
      Effect.succeed(
        foundNothing(kinds, { _tag: "Unavailable", reason: "index" }),
      ),
    ),
    marks: Effect.fn("PdfTexts.none.marks")(({ units }) =>
      Effect.succeed(units.map(() => NO_PAGE_MARKS)),
    ),
    facts: Effect.fn("PdfTexts.none.facts")(() => Effect.succeed(null)),
    outline: Effect.fn("PdfTexts.none.outline")(() => Effect.succeed([])),
    storedMd5: Effect.fn("PdfTexts.none.storedMd5")(() => Effect.succeed(null)),
    unoutlined: Effect.fn("PdfTexts.none.unoutlined")(() =>
      Effect.succeed(null),
    ),
    withText: Effect.succeed([]),
    recordParts: Effect.fn("PdfTexts.none.recordParts")(() =>
      Effect.succeed([]),
    ),
    pages: Effect.fn("PdfTexts.none.pages")(() => Effect.succeed([])),
    citingPaperCounts: Effect.fn("PdfTexts.none.citingPaperCounts")(() =>
      Effect.succeed(NO_CITING_PAPERS),
    ),
    citingPapers: Effect.fn("PdfTexts.none.citingPapers")(() =>
      Effect.succeed([]),
    ),
    citationPlaces: Effect.fn("PdfTexts.none.citationPlaces")(({ pairs }) =>
      Effect.succeed(pairs.map(() => null)),
    ),
    citations: Effect.fn("PdfTexts.none.citations")(() =>
      Effect.succeed(noCitations(NO_PDF_TEXT)),
    ),
    configure: Effect.fn("PdfTexts.none.configure")(() => Effect.void),
  }),
);

export function searchWithPages(
  search: ItemSearch["Service"],
  pages: Pick<PdfTexts["Service"], "find" | "marks" | "citations">,
): SearchPort {
  const withoutPages = (request: SearchRequest): SearchRequest => ({
    ...request,
    kinds: request.kinds.filter((kind) => kind !== PAGE_KIND),
  });
  return {
    find: Effect.fn("PdfTexts.search.find")(function* (request) {
      if (!request.kinds.includes(PAGE_KIND))
        return yield* search.find(request);
      const own = yield* search.find(withoutPages(request));
      const found = yield* pages.find({ ...request, kinds: [PAGE_KIND] });
      // While a next window can bring hits by whole words and word starts, the inside hits stay out.
      const shown = own.next === null ? [false, true] : [false];
      const left =
        own.next !== null && found.hits.some(({ inside }) => inside === true);
      return {
        hits: shown.flatMap((inside) =>
          [own, found].flatMap(({ hits }) =>
            hits.filter((hit) => (hit.inside === true) === inside),
          ),
        ),
        indexes: [
          ...own.indexes,
          ...found.indexes.map((pages) => ({
            ...pages,
            cut: pages.cut || left,
          })),
        ],
        next: own.next,
      };
    }),
    findNext: Effect.fn("PdfTexts.search.findNext")((request, cursor) =>
      search.findNext(withoutPages(request), cursor),
    ),
    namedPapers: search.namedPapers,
    newestPapers: search.newestPapers,
    citations: pages.citations,
    marks: Effect.fn("PdfTexts.search.marks")(function* ({ terms, units }) {
      const { pages: pageUnits = [], own = [] } = Object.groupBy(
        units,
        ({ kind }) => (kind === PAGE_KIND ? "pages" : "own"),
      );
      const marks = (yield* search.marks({ terms, units: own })).values();
      const pageMarks = (
        pageUnits.length === 0
          ? []
          : yield* pages.marks({ terms, units: pageUnits })
      ).values();
      return units.map(
        ({ kind }) =>
          (kind === PAGE_KIND ? pageMarks : marks).next().value ??
          NO_PAGE_MARKS,
      );
    }),
  };
}
