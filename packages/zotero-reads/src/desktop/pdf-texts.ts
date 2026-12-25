import type { LibraryScope } from "#contract/library-scope.ts";
import type {
  ChangeEvent,
  CitationPair,
  CitationPlace,
  CitingPaper,
  CitingPaperCounts,
  DbUnavailable,
  FileReadsConfig,
  LibraryPdf,
  PdfPagesRequest,
  PdfTextFacts,
  PdfTextFile,
  PdfTextRecord,
  ReadsConfig,
  UnoutlinedPdf,
} from "#contract/rpc.ts";
import type { PdfTextsLayer } from "#worker/pdf-texts.ts";
import {
  Array as Arr,
  Clock,
  Effect,
  Equal,
  Latch,
  Layer,
  PubSub,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import {
  getAttachmentByKey,
  getAttachmentsByIDs,
  getCitableItemsOf,
  getItemDisplayRefsByIDs,
  getItemIDsByKey,
  getLibraries,
  getPagesOfPapers,
  getPapersOfHits,
  getPdfAttachments,
  getPdfsOfPapers,
  getSearchHitItems,
  resolveIndexedKeyLibraries,
} from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import { parseItemDate } from "@zotlit/db/domain";
import { attachmentAbsPath } from "@zotlit/db/path";
import type {
  CitableLibrary,
  CitationPair as ItemPair,
  CitationPlaceInPdf,
  CitingPaperPdf,
  CitingPdf,
  FileStamp,
  OnePaper,
  PaperCopies,
  PageMarks,
  PageRow,
  PageScope,
  PdfCounter,
  PdfCounts,
  PdfFileState,
  StoredPdfs,
} from "@zotlit/db/pdf-text";
import {
  citationPlacesIn,
  citationsOfPairs,
  citedItemsOf,
  citingPdfsOf,
  copiesOf,
  deletePdfTexts,
  heldUntilWrite,
  holdsTexts,
  insidePages,
  markSourceUsed,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  labelFromField,
  matchingPages,
  openPdfTextStore,
  pageMarks,
  papersCitedBy,
  papersCiting,
  pdfCounter,
  readCitableLibrary,
  readPaperCopies,
  settleCitations,
  storedLabels,
  storedMd5,
  storedOutline,
  storedParts,
  storedText,
  textsOfPdfsOf,
  viewsOfPart,
} from "@zotlit/db/pdf-text";
import type { UnitQuery } from "@zotlit/db/search";
import {
  insideMatch,
  PAGE_TEXTS,
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { TEXT_START, textLengths, UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
  CitationsRequest,
  FoundCitations,
  MarksRequest,
  SearchHit,
  SearchIndexState,
  SearchRequest,
  UnitMarks,
  UnreadPaper,
} from "@zotlit/item-query";
import {
  foundNothing,
  matchesOfHit,
  NO_PDF_TEXT,
  noCitations,
} from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import type { LogicalPage } from "@zotlit/shared/document-view";
import { failureFacts } from "@zotlit/shared/log-text";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { openReplaceable } from "./replaceable-file.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { resolveLibraryScope } from "#contract/library-scope.ts";
import { fileConfigOf } from "#contract/rpc.ts";
import { Connection, read, toDbUnavailable } from "#worker/connection.ts";
import { keyTargets, rowsByIndexedKey } from "#worker/items-by-indexed-keys.ts";
import {
  NO_CITING_PAPERS,
  NO_PAGE_MARKS,
  PdfTexts,
} from "#worker/pdf-texts.ts";
import { citationsFailed, indexFailed } from "#worker/unit-search.ts";

/** Another window can write to the store. In a file that has tables, the vacuum mode has an effect only after a `vacuum`. */
const PRAGMAS = `
  pragma auto_vacuum = incremental;
  pragma journal_mode = wal;
  pragma synchronous = normal;
  pragma busy_timeout = 5000;`;

const MARK_PAGES_PER_TURN = 20;

const deflate = (part: string): Uint8Array =>
  deflateRawSync(part, { level: 9 });
const inflate = (data: Uint8Array): string =>
  inflateRawSync(data).toString("utf8");

interface PaperPage extends PageRow {
  readonly parentItemID: number;
}

function pageHits(pages: readonly PaperPage[]): SearchHit[] {
  const ofFile = Map.groupBy(pages, ({ itemID }) => itemID);
  return pages.map(({ matchingPageCount, ...page }) => {
    const listed = ofFile.get(page.itemID)!;
    const unlisted =
      page.pageIndex === listed[0]!.pageIndex
        ? matchingPageCount - listed.length
        : 0;
    return {
      kind: "page",
      ...page,
      attachmentID: page.itemID,
      ...(unlisted > 0 && { unlisted }),
    };
  });
}

interface Store {
  readonly sqlite: DatabaseSync;
  readonly db: ZoteroWriteDatabase;
  readonly counts: PdfCounter;
  readonly unread: UnreadCounter;
}

interface UnreadRequest {
  readonly sourceID: string;
  readonly libraryIDs: readonly number[];
  readonly dataDir: string;
  readonly baseAttachmentPath: string | null;
}

/**
 * How many PDFs of the libraries are on this computer and have no text in the
 * store. ZotLit cannot read a PDF that is only in the storage of Zotero, so a
 * count with it would never reach 0.
 */
type UnreadCounter = (client: ZoteroDatabase, request: UnreadRequest) => number;

const countUnread = (
  db: ZoteroDatabase,
  client: ZoteroDatabase,
  { sourceID, libraryIDs, ...dirs }: UnreadRequest,
): number => {
  const pdfs = getPdfAttachments(client).filter(({ libraryID }) =>
    libraryIDs.includes(libraryID),
  );
  const ids = pdfs.map(({ itemID }) => itemID);
  const read = new Map(
    textsOfPdfsOf(db, sourceID, ids).map(({ itemID, key }) => [itemID, key]),
  );
  const unread = pdfs.filter(({ itemID, key }) => read.get(itemID) !== key);
  const files = getAttachmentsByIDs(
    client,
    unread.map(({ itemID }) => itemID),
  );
  return files.filter((file) => {
    const path = attachmentAbsPath(file, dirs);
    return path !== null && existsSync(path);
  }).length;
};

/** An answer of a list asks for the same count one time for each page of its rows. */
const unreadCounter = (db: ZoteroDatabase): UnreadCounter => {
  const counted = heldUntilWrite(
    db,
    (client: ZoteroDatabase, request: UnreadRequest) =>
      countUnread(db, client, request),
  );
  let last: UnreadRequest | null = null;
  return (client, request) => {
    if (last === null || !Equal.equals(last, request)) last = request;
    return counted(client, last);
  };
};

function openStore(
  config: FileReadsConfig,
  onReplaced: () => void,
): Store | null {
  const { searchIndex } = config;
  if (!searchIndex?.pdfTextPath) return null;
  return openReplaceable(
    searchIndex.pdfTextPath,
    (sqlite) => {
      loadSearchTokenizer(sqlite, searchIndex.library);
      sqlite.exec(PRAGMAS);
      const db = connectClient(sqlite);
      openPdfTextStore(db, searchIndex.version);
      return { sqlite, db, counts: pdfCounter(db), unread: unreadCounter(db) };
    },
    onReplaced,
  );
}

interface PapersInLibraries {
  readonly papers: readonly string[];
  readonly libraryIDs: readonly number[];
}

const storeBytes = (path: string): number =>
  ["", "-wal", "-shm"].reduce(
    (sum, suffix) =>
      sum + (statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0),
    0,
  );

/** "listing": the reading does not know the state of each file yet. */
type Reading = "none" | "listing" | readonly PdfFileState[];

function pagesState(
  {
    searchable,
    unindexed,
    noText = 0,
    unread = 0,
  }: StoredPdfs & Partial<PdfCounts>,
  updating: boolean,
): SearchIndexState {
  const done = searchable + noText;
  const total = done + unindexed + unread;
  return done < total
    ? { _tag: "Building", done, total }
    : { _tag: "Ready", updating };
}

const labelOf = (
  {
    printed,
    fallback,
    pageIndex,
    pageCount,
  }: Pick<PageMarks, "printed" | "fallback" | "pageCount"> & {
    readonly pageIndex: number;
  },
  field: string | undefined,
): string | null =>
  printed ??
  (field === undefined
    ? null
    : labelFromField(field, { pageIndex, pageCount })) ??
  fallback;

const placeKey = ({ textID, citedItemID }: CitingPdf): string =>
  `${textID} ${citedItemID}`;

export const layerPdfTexts = (initial: FileReadsConfig | null): PdfTextsLayer =>
  Layer.effect(PdfTexts)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const scope = yield* Scope.Scope;
      const indexing = yield* Semaphore.make(1);
      let config = initial;
      let opened: Store | null = null;
      let reading: Reading = "none";
      let listedSourceID: string | null = null;
      /** Held only until the Reader has read all PDFs. A refresh of the library gives a new `client`. */
      let citable: {
        readonly client: ZoteroDatabase;
        readonly sourceID: string;
        readonly library: CitableLibrary;
      } | null = null;
      const copiesByClient = new WeakMap<ZoteroDatabase, PaperCopies>();
      const citationsDue = yield* Queue.sliding<void>(1);
      let textsRevision = 0;
      /** A failed search also counts as ended. */
      let lastCitationSearch: {
        readonly client: ZoteroDatabase;
        readonly textsRevision: number;
      } | null = null;
      const events = yield* PubSub.unbounded<ChangeEvent>();
      let announced: { readonly textsRevision: number } | null = null;
      let answeredWithUnread = false;
      const noQuery = yield* Latch.make(true);
      let queries = 0;

      const close = Effect.sync(() => {
        opened?.sqlite.close();
        opened = null;
        if (reading !== "none") reading = "listing";
        listedSourceID = null;
        citable = null;
        lastCitationSearch = null;
      });
      yield* Effect.addFinalizer(() => close);

      const store = Effect.try({
        try: () =>
          (opened ??=
            config &&
            openStore(config, () =>
              PubSub.publishUnsafe(events, {
                _tag: "search-file-replaced",
                file: "pdf-texts",
              }),
            )),
        catch: toDbUnavailable,
      });

      const storePath = () => config?.searchIndex?.pdfTextPath;

      const madeStore = Effect.suspend(() => {
        const path = storePath();
        return path && existsSync(path) ? store : Effect.succeed(null);
      });

      // After a change of the config, the connection still gives the old database for a time.
      const sourceIDOf = (client: ZoteroDatabase) =>
        Effect.map(connection.identity(client), (identity) =>
          identity.kind === "file"
            ? (identity.databasePath ?? "")
            : identity.id,
        );

      const onStore = <A>({ db }: Store, use: (db: ZoteroWriteDatabase) => A) =>
        Effect.andThen(
          Effect.yieldNow,
          Effect.try({ try: () => use(db), catch: toDbUnavailable }),
        );

      const runSteps = Effect.fnUntraced(function* <A>(
        { sqlite }: Store,
        steps: Generator<void, A>,
      ): Effect.fn.Return<A | null, DbUnavailable> {
        while (true) {
          do {
            yield* noQuery.await;
            yield* Effect.yieldNow;
          } while (!Latch.isOpen(noQuery));
          if (!sqlite.isOpen) return null;
          const step = yield* Effect.try({
            try: () => steps.next(),
            catch: toDbUnavailable,
          });
          if (step.done) return step.value;
        }
      });

      const settle = (held: Store) =>
        runSteps(held, settleTexts(held.db, inflate)).pipe(
          Effect.ensuring(Queue.offer(citationsDue, undefined)),
        );

      const index = (held: Store) => settle(held).pipe(indexing.withPermits(1));

      const inBackground = (work: Effect.Effect<unknown, DbUnavailable>) =>
        work.pipe(
          Effect.catch((error) =>
            Effect.logWarning("The text of the PDFs could not be indexed").pipe(
              Effect.annotateLogs({ failure: failureFacts(error) }),
              withLogCategory("zotero-reads", "pdf-texts"),
            ),
          ),
          Effect.forkIn(scope),
        );

      const readsPdfs = () =>
        reading === "listing" ||
        (reading !== "none" && reading.some(({ file }) => file === "unread"));

      const announce = PubSub.publish(events, {
        _tag: "citations-state-changed",
      });

      const announceReading = Effect.suspend(() => {
        if (!answeredWithUnread) return Effect.void;
        answeredWithUnread = false;
        return announce;
      });

      const announceSettled = Effect.suspend(() => {
        const ended =
          readsPdfs() || lastCitationSearch?.textsRevision !== textsRevision
            ? null
            : lastCitationSearch;
        if (ended === announced) return Effect.void;
        announced = ended;
        return ended === null ? Effect.void : announce;
      });

      const citableLibrary = Effect.fnUntraced(function* (held: Store) {
        const client = yield* connection.borrow;
        if (citable?.client === client) return citable;
        const sourceID = yield* sourceIDOf(client);
        const library = yield* runSteps(held, readCitableLibrary(client));
        if (library === null) return null;
        citable = { client, sourceID, library };
        return citable;
      }, Effect.scoped);

      const releaseCitable = Effect.sync(() => {
        if (!readsPdfs()) citable = null;
      });

      const cite = Effect.gen(function* () {
        const held = yield* madeStore;
        if (held === null) return;
        const client = yield* Effect.scoped(connection.borrow);
        const taken = { client, textsRevision };
        yield* Effect.gen(function* () {
          const source = yield* citableLibrary(held);
          if (source !== null)
            yield* runSteps(held, settleCitations(held.db, source, inflate));
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              lastCitationSearch = taken;
            }),
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "The citations in the PDFs could not be found",
          ).pipe(
            Effect.annotateLogs({ failure: failureFacts(error) }),
            withLogCategory("zotero-reads", "pdf-texts"),
          ),
        ),
        Effect.andThen(releaseCitable),
        Effect.andThen(announceSettled),
        Effect.withSpan("PdfTexts.cite"),
      );
      yield* Queue.take(citationsDue).pipe(
        Effect.andThen(cite),
        Effect.forever,
        Effect.forkIn(scope),
      );

      const queryOf = Effect.fnUntraced(function* (
        held: Store,
        terms: SearchRequest["terms"],
      ): Effect.fn.Return<UnitQuery | null, DbUnavailable> {
        const tokens = yield* onStore(held, (db) =>
          unitTokens(db, terms.flat().map(unitTermText)),
        );
        return unitQuery(terms, tokens, { lengths: textLengths() });
      });

      const find = Effect.fnUntraced(function* (request: SearchRequest) {
        const held = yield* madeStore;
        const { kinds, within, libraryIDs, hit } = request;
        if (held === null)
          return foundNothing(kinds, { _tag: "Unavailable", reason: "index" });
        const query = yield* queryOf(held, request.terms);
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        const files =
          within === undefined
            ? null
            : yield* read(client, (c) =>
                getPdfsOfPapers(c, within).map(({ itemID }) => itemID),
              );
        // Before the rows: a text that is indexed between the two reads must not make short rows look complete.
        const counts = yield* onStore(held, () =>
          typeof reading === "object"
            ? held.counts.listed(sourceID, reading)
            : held.counts.stored(sourceID),
        );
        const scope: PageScope = {
          attachmentIDs: files,
          pagesOfFile: request.otherMatchesShown,
        };
        const rowsOf = Effect.fnUntraced(function* (
          search: (db: ZoteroDatabase) => readonly PageRow[],
        ) {
          const rows = yield* onStore(held, search);
          const attachments = [
            ...new Map(rows.map((row) => [row.itemID, row])).values(),
          ];
          const papers = yield* read(client, (c) =>
            getPapersOfHits(c, { attachments, libraryIDs, hit }),
          );
          return rows.flatMap((row): PaperPage[] => {
            const parentItemID = papers.get(row.itemID);
            return parentItemID === undefined ? [] : [{ ...row, parentItemID }];
          });
        });
        const strict = pageHits(
          query === null
            ? []
            : yield* rowsOf((db) =>
                matchingPages(db, sourceID, {
                  ...scope,
                  match: unitMatch(query),
                }),
              ),
        );
        const room =
          UNIT_WINDOW - strict.reduce((sum, hit) => sum + matchesOfHit(hit), 0);
        const match = query && insideMatch(query, PAGE_TEXTS);
        const inside =
          match === null || room <= 0
            ? []
            : yield* rowsOf((db) =>
                insidePages(db, sourceID, { ...scope, match }),
              );
        const noRoom = match !== null && (room <= 0 || inside.length > room);
        return {
          hits: [
            ...strict,
            ...pageHits(inside.slice(0, Math.max(room, 0))).map((page) => ({
              ...page,
              inside: true as const,
            })),
          ],
          indexes: [
            {
              index: "pages" as const,
              state: pagesState(counts, reading === "listing"),
              cut: (query?.cut ?? false) || noRoom,
              ...(query?.longPhrase && { longPhrase: true as const }),
              ...(query?.droppedTerms && { droppedTerms: true as const }),
              ...(query?.hasShortWord && { wordStartLetters: TEXT_START }),
            },
          ],
          next: null,
        };
      }, Effect.scoped);

      const marks = Effect.fnUntraced(function* ({
        terms,
        units,
      }: MarksRequest) {
        const held = yield* madeStore;
        const query = held && (yield* queryOf(held, terms));
        if (held === null || query === null)
          return units.map(() => NO_PAGE_MARKS);
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        const fields = yield* read(client, (c) =>
          getPagesOfPapers(
            c,
            units.map(({ itemID }) => itemID),
          ),
        );
        const turns = yield* Effect.forEach(
          Arr.chunksOf(units, MARK_PAGES_PER_TURN),
          (turn) =>
            onStore(held, (db) =>
              pageMarks(db, sourceID, {
                pages: turn.map(({ itemID, pageIndex = 0 }) => ({
                  itemID,
                  pageIndex,
                })),
                query,
                inflate,
              }),
            ),
          { concurrency: 1 },
        );
        const found = turns.flat();
        return units.map(({ itemID, pageIndex = 0 }, at): UnitMarks => {
          const page = found[at];
          return page
            ? {
                pageLabel: labelOf({ ...page, pageIndex }, fields.get(itemID)),
                page: {
                  md5: page.md5,
                  end: page.end,
                  sentences: page.sentences,
                  rest: page.rest,
                },
                fields: [
                  { field: "page", text: page.text, ranges: page.ranges },
                ],
              }
            : NO_PAGE_MARKS;
        });
      }, Effect.scoped);

      const paperCopies = Effect.fnUntraced(function* (client: ZoteroDatabase) {
        const known = copiesByClient.get(client);
        if (known !== undefined) return known;
        const copies = yield* read(client, readPaperCopies);
        copiesByClient.set(client, copies);
        return copies;
      });

      const itemIDsOf = (client: ZoteroDatabase, papers: readonly string[]) =>
        read(client, (c) =>
          rowsByIndexedKey(keyTargets(c, papers), (libraryID, keys) =>
            getItemIDsByKey(c, libraryID, keys),
          ),
        );

      const libraryIDsOf = (
        client: ZoteroDatabase,
        scope: LibraryScope | null,
      ) =>
        read(client, (c) =>
          resolveLibraryScope(getLibraries(c), scope).available.map(
            ({ libraryID }) => libraryID,
          ),
        );

      const pdfsThatCite = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        {
          citedItemIDs,
          copies,
          libraryIDs,
        }: {
          readonly citedItemIDs: readonly number[];
          readonly copies: PaperCopies;
          readonly libraryIDs: readonly number[];
        },
      ) {
        const sourceID = yield* sourceIDOf(client);
        const withCopies = new Set(
          citedItemIDs.flatMap((itemID) => copiesOf(copies, itemID)),
        );
        const pdfs = yield* onStore(held, (db) =>
          citingPdfsOf(db, sourceID, [...withCopies]),
        );
        const uniquePdfs = [
          ...new Map(pdfs.map((pdf) => [pdf.itemID, pdf])).values(),
        ];
        const paperOfPdf = yield* read(client, (c) =>
          getPapersOfHits(c, {
            attachments: uniquePdfs,
            libraryIDs,
            hit: null,
          }),
        );
        return { pdfs, paperOfPdf };
      });

      const placesIn = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        citations: readonly CitingPdf[],
      ): Effect.fn.Return<
        ReadonlyMap<string, CitationPlaceInPdf>,
        DbUnavailable
      > {
        const items = new Map(
          (yield* read(client, (c) =>
            getCitableItemsOf(
              c,
              citations.map(({ citedItemID }) => citedItemID),
            ),
          )).map((item) => [item.itemID, item]),
        );
        const places = new Map<string, CitationPlaceInPdf>();
        for (const [textID, ofText] of Map.groupBy(
          citations,
          (citation) => citation.textID,
        )) {
          const references = new Map(
            ofText.flatMap((citation) => {
              const item = items.get(citation.citedItemID);
              return item === undefined
                ? []
                : [[placeKey(citation), { ...citation, item }] as const];
            }),
          );
          const found = yield* runSteps(
            held,
            citationPlacesIn(
              held.db,
              {
                textID,
                pageCount: ofText[0]!.pageCount,
                md5: ofText[0]!.md5,
              },
              { references: [...references.values()], inflate },
            ),
          );
          if (found === null) continue;
          for (const [at, key] of [...references.keys()].entries())
            places.set(key, found[at]!);
        }
        return places;
      });

      const placesOf = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        {
          pairs,
          libraryIDs,
        }: {
          readonly pairs: readonly ItemPair[];
          readonly libraryIDs: readonly number[];
        },
      ): Effect.fn.Return<(CitationPlace | null)[], DbUnavailable> {
        const copies = yield* paperCopies(client);
        const { pdfs, paperOfPdf } = yield* pdfsThatCite(held, client, {
          citedItemIDs: pairs.flatMap(({ cited }) => cited),
          copies,
          libraryIDs,
        });
        const citations = citationsOfPairs(pdfs, { pairs, paperOfPdf, copies });
        const places = yield* placesIn(held, client, citations.flat());
        const { fields, items } = yield* read(client, (c) => ({
          fields: getPagesOfPapers(
            c,
            citations.flat().map(({ itemID }) => itemID),
          ),
          items: getItemDisplayRefsByIDs(c, [...paperOfPdf.values()]),
        }));
        const attachmentKeyOf = ({ key, itemID }: CitingPdf) => {
          const { indexedKey } = items.get(paperOfPdf.get(itemID)!)!;
          return formatIndexedKey(key, parseIndexedKey(indexedKey)?.groupID);
        };
        return citations.map((ofPair): CitationPlace | null => {
          const found = ofPair.flatMap((pdf) => {
            const place = places.get(placeKey(pdf));
            return place === undefined ? [] : [{ pdf, place }];
          });
          const shown =
            found.find(({ place }) => place._tag === "Mention") ?? found[0];
          if (shown === undefined) return null;
          const { pdf, place } = shown;
          const { pageIndex, text, ranges, anchor } = place;
          const inPdf = {
            attachmentKey: attachmentKeyOf(pdf),
            pageIndex,
            pageLabel: labelOf(place, fields.get(pdf.itemID)),
            text: { text, ranges },
            anchor,
          };
          return place._tag === "Mention"
            ? {
                _tag: "Mention",
                ...inPdf,
                count: place.count,
              }
            : { _tag: "Reference", ...inPdf };
        });
      });

      const citationPlaces = Effect.fnUntraced(function* ({
        scope,
        pairs,
      }: {
        readonly scope: LibraryScope | null;
        readonly pairs: readonly CitationPair[];
      }): Effect.fn.Return<
        readonly (CitationPlace | null)[],
        DbUnavailable,
        Scope.Scope
      > {
        const held = yield* madeStore;
        if (held === null) return pairs.map(() => null);
        const client = yield* connection.borrow;
        const libraryIDs = yield* libraryIDsOf(client, scope);
        const items = yield* itemIDsOf(client, [
          ...new Set(
            pairs.flatMap(({ citing, cited }) => [...citing, ...cited]),
          ),
        ]);
        const idsOf = (papers: readonly string[]) =>
          papers.flatMap((key) => items.get(key)?.itemID ?? []);
        return yield* placesOf(held, client, {
          pairs: pairs.map(({ citing, cited }) => ({
            citing: idsOf(citing),
            cited: idsOf(cited),
          })),
          libraryIDs,
        });
      }, Effect.scoped);

      const citingPdfs = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        { papers, libraryIDs }: PapersInLibraries,
      ): Effect.fn.Return<
        Map<string, readonly OnePaper<CitingPaperPdf>[]>,
        DbUnavailable
      > {
        const items = yield* itemIDsOf(client, papers);
        const copies = yield* paperCopies(client);
        const { pdfs, paperOfPdf } = yield* pdfsThatCite(held, client, {
          citedItemIDs: Array.from(items.values(), ({ itemID }) => itemID),
          copies,
          libraryIDs,
        });
        const citing = papersCiting(pdfs, { paperOfPdf, copies });
        return new Map(
          [...items].flatMap(([indexedKey, { itemID }]) => {
            const found = citing.get(itemID);
            return found === undefined ? [] : [[indexedKey, found]];
          }),
        );
      });

      const pdfsByPaper = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        {
          paperIDs,
          libraryIDs,
        }: {
          readonly paperIDs: readonly number[];
          readonly libraryIDs: readonly number[];
        },
      ) {
        const sourceID = yield* sourceIDOf(client);
        const everywhere = yield* read(client, (c) =>
          getPdfsOfPapers(c, paperIDs),
        );
        const pdfs = everywhere.filter(({ libraryID }) =>
          libraryIDs.includes(libraryID),
        );
        const stored = yield* onStore(held, (db) =>
          textsOfPdfsOf(
            db,
            sourceID,
            pdfs.map(({ itemID }) => itemID),
          ),
        );
        const texts = new Map(stored.map((text) => [text.itemID, text]));
        return Map.groupBy(
          pdfs.map((pdf) => {
            const text = texts.get(pdf.itemID);
            return { ...pdf, text: text?.key === pdf.key ? text : null };
          }),
          ({ paperID }) => paperID,
        );
      });

      const citedPapers = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        { papers, libraryIDs }: PapersInLibraries,
      ) {
        const sourceID = yield* sourceIDOf(client);
        const items = yield* itemIDsOf(client, papers);
        const copies = yield* paperCopies(client);
        const withCopies = (itemIDs: Iterable<number>) => [
          ...new Set(
            Array.from(itemIDs).flatMap((itemID) => copiesOf(copies, itemID)),
          ),
        ];
        const pdfsOf = yield* pdfsByPaper(held, client, {
          paperIDs: withCopies(
            Array.from(items.values(), ({ itemID }) => itemID),
          ),
          libraryIDs,
        });
        const readPdfs = [...pdfsOf.values()].flatMap((pdfs) =>
          pdfs.flatMap(({ text }) => (text ? [text.itemID] : [])),
        );
        const citedItems = yield* onStore(held, (db) =>
          citedItemsOf(db, sourceID, readPdfs),
        );
        const cited = Map.groupBy(citedItems, ({ itemID }) => itemID);
        const citedPdfs = yield* pdfsByPaper(held, client, {
          paperIDs: withCopies(
            citedItems.map(({ citedItemID }) => citedItemID),
          ),
          libraryIDs,
        });
        const found = new Map<string, readonly OnePaper<number>[]>();
        const unread = new Map<string, UnreadPaper>();
        for (const [indexedKey, { itemID }] of items) {
          const pdfs = copiesOf(copies, itemID).flatMap(
            (copy) => pdfsOf.get(copy) ?? [],
          );
          if (!pdfs.some(({ text }) => text !== null && text.textPages > 0))
            unread.set(indexedKey, pdfs.length === 0 ? "no-pdf" : "no-text");
          const citedItemIDs = new Set(
            pdfs.flatMap((pdf) =>
              (cited.get(pdf.itemID) ?? []).map(
                ({ citedItemID }) => citedItemID,
              ),
            ),
          );
          found.set(
            indexedKey,
            papersCitedBy(itemID, {
              cited: [...citedItemIDs],
              copies,
              textsOf: (copy) =>
                (citedPdfs.get(copy) ?? []).flatMap(({ text }) =>
                  text === null ? [] : [text.textID],
                ),
            }),
          );
        }
        return { found, unread };
      });

      const citationsSettled = (client: ZoteroDatabase) =>
        !readsPdfs() &&
        lastCitationSearch?.client === client &&
        lastCitationSearch.textsRevision === textsRevision;

      const unreadPdfs = Effect.fnUntraced(function* (
        held: Store,
        client: ZoteroDatabase,
        libraryIDs: readonly number[],
      ) {
        if (reading !== "none" || config === null) return 0;
        const { databasePath, baseAttachmentPath = null } = config;
        const sourceID = yield* sourceIDOf(client);
        return yield* onStore(held, () =>
          held.unread(client, {
            sourceID,
            libraryIDs,
            dataDir: dirname(databasePath),
            baseAttachmentPath,
          }),
        );
      });

      const citations = Effect.fnUntraced(function* ({
        direction,
        papers,
        libraryIDs,
      }: CitationsRequest): Effect.fn.Return<
        FoundCitations,
        DbUnavailable,
        Scope.Scope
      > {
        const held = yield* madeStore;
        const noText = () => {
          answeredWithUnread = true;
          return noCitations(NO_PDF_TEXT);
        };
        if (held === null) return noText();
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        // The reading is off, and nobody read a PDF of this source, or a person deleted the texts.
        if (reading === "none") {
          const { searchable, unindexed } = held.counts.stored(sourceID);
          if (searchable + unindexed === 0) return noText();
        }
        // Before the papers: a search for citations that ends between the two must not make an old answer look complete.
        const updating = !citationsSettled(client);
        const notRead = updating
          ? 0
          : yield* unreadPdfs(held, client, libraryIDs);
        if (notRead > 0) answeredWithUnread = true;
        const request = { papers, libraryIDs };
        const {
          found,
          unread,
        }: {
          readonly found: ReadonlyMap<string, readonly OnePaper<unknown>[]>;
          readonly unread: FoundCitations["unread"];
        } =
          direction === "citing"
            ? {
                found: yield* citingPdfs(held, client, request),
                unread: new Map(),
              }
            : yield* citedPapers(held, client, request);
        const items = yield* read(client, (c) =>
          getItemDisplayRefsByIDs(
            c,
            [...found.values()].flat().flatMap(({ itemIDs }) => itemIDs),
          ),
        );
        const keysOf = ({ itemIDs }: OnePaper<unknown>) =>
          itemIDs.flatMap((itemID) => {
            const item = items.get(itemID);
            return item && libraryIDs.includes(item.libraryID)
              ? [item.indexedKey]
              : [];
          });
        return {
          papers: new Map(
            Array.from(found, ([indexedKey, others]) => [
              indexedKey,
              others.map(keysOf).filter(({ length }) => length > 0),
            ]),
          ),
          unread,
          state: {
            _tag: "Ready",
            updating,
            // What a paper cites depends on its own PDFs alone, and `unread` tells of them.
            ...(direction === "citing" &&
              notRead > 0 && { unreadPdfs: notRead }),
          },
        };
      }, Effect.scoped);

      const citingPaperCounts = Effect.fnUntraced(function* ({
        scope,
        papers,
      }: {
        readonly scope: LibraryScope | null;
        readonly papers: readonly string[];
      }): Effect.fn.Return<CitingPaperCounts, DbUnavailable, Scope.Scope> {
        const held = yield* madeStore;
        if (held === null) return NO_CITING_PAPERS;
        const client = yield* connection.borrow;
        // Before the counts: a search for citations that ends between the two must not make old counts look complete.
        const settled = citationsSettled(client);
        const libraryIDs = yield* libraryIDsOf(client, scope);
        const citing = yield* citingPdfs(held, client, { papers, libraryIDs });
        return {
          counts: new Map(
            Array.from(citing, ([key, { length }]) => [key, length]),
          ),
          settled,
          unreadPdfs: yield* unreadPdfs(held, client, libraryIDs),
        };
      }, Effect.scoped);

      const citingPapers = Effect.fnUntraced(function* ({
        scope,
        paper,
      }: {
        readonly scope: LibraryScope | null;
        readonly paper: string;
      }): Effect.fn.Return<readonly CitingPaper[], DbUnavailable, Scope.Scope> {
        const held = yield* madeStore;
        if (held === null) return [];
        const client = yield* connection.borrow;
        const libraryIDs = yield* libraryIDsOf(client, scope);
        const citing = yield* citingPdfs(held, client, {
          papers: [paper],
          libraryIDs,
        });
        const pdfs = (citing.get(paper) ?? []).map(({ first }) => first);
        if (pdfs.length === 0) return [];
        const items = yield* read(
          client,
          (c) =>
            new Map(
              getSearchHitItems(
                c,
                pdfs.map(({ paperID }) => paperID),
              ).map((item) => [item.itemID, item]),
            ),
        );
        const yearOf = ({ paperID }: CitingPaperPdf) =>
          parseItemDate(items.get(paperID)?.fields.date)?.year ?? 0;
        const newest = pdfs.toSorted((a, b) => {
          const years = yearOf(b) - yearOf(a);
          return years === 0 ? b.paperID - a.paperID : years;
        });
        const cited = yield* itemIDsOf(client, [paper]);
        const places = yield* placesOf(held, client, {
          pairs: newest.map(({ paperID }) => ({
            citing: [paperID],
            cited: Array.from(cited.values(), ({ itemID }) => itemID),
          })),
          libraryIDs,
        });
        return newest.flatMap(({ paperID }, at) => {
          const place = places[at];
          const item = items.get(paperID);
          return place && item
            ? [
                {
                  indexedKey: item.indexedKey,
                  title: item.fields.title ?? "",
                  place,
                },
              ]
            : [];
        });
      }, Effect.scoped);

      const facts = Effect.fnUntraced(function* (
        itemID: number,
      ): Effect.fn.Return<PdfTextFacts, DbUnavailable, Scope.Scope> {
        if (!storePath()) return null;
        const held = yield* madeStore;
        const unread = {
          _tag: "Unread" as const,
          fileMissing:
            typeof reading === "object" &&
            reading.some(
              (pdf) => pdf.itemID === itemID && pdf.file === "missing",
            ),
        };
        if (held === null) return unread;
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        const field = yield* read(client, (c) => getPagesOfPapers(c, [itemID]));
        return yield* onStore(held, (db): PdfTextFacts => {
          const text = storedText(db, sourceID, itemID);
          if (text === null) return unread;
          if (text.unindexed > 0) return { _tag: "Unindexed" };
          const { pageCount, textPages } = text;
          return {
            _tag: "Read",
            pageCount,
            textPages,
            pageLabels: storedLabels(db, text).map((stored, pageIndex) =>
              labelOf({ ...stored, pageIndex, pageCount }, field.get(itemID)),
            ),
          };
        });
      }, Effect.scoped);

      const heldText = Effect.fnUntraced(function* (itemID: number) {
        const held = yield* madeStore;
        if (held === null) return null;
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        const text = yield* onStore(held, (db) =>
          storedText(db, sourceID, itemID),
        );
        return text !== null && text.unindexed === 0 ? { held, text } : null;
      }, Effect.scoped);

      const outline = Effect.fnUntraced(function* (itemID: number) {
        const found = yield* heldText(itemID);
        if (found === null) return [];
        return yield* onStore(found.held, (db) =>
          storedOutline(db, found.text, inflate),
        );
      });

      const attachmentIDOf = Effect.fnUntraced(function* (
        attachmentKey: string,
      ) {
        const client = yield* connection.borrow;
        return yield* read(client, (c) => {
          const [target] = resolveIndexedKeyLibraries(c, [attachmentKey]);
          return target
            ? getAttachmentByKey(c, target.key, target.libraryID)?.itemID
            : undefined;
        });
      }, Effect.scoped);

      const unoutlined = Effect.fnUntraced(function* (
        attachmentKey: string,
      ): Effect.fn.Return<UnoutlinedPdf | null, DbUnavailable> {
        const itemID = yield* attachmentIDOf(attachmentKey);
        const found = itemID === undefined ? null : yield* heldText(itemID);
        if (found === null || found.text.textPages === 0) return null;
        const { textID, md5 } = found.text;
        const own = yield* onStore(found.held, (db) =>
          storedOutline(db, found.text, inflate),
        );
        return own.length === 0 ? { textID, md5 } : null;
      });

      const md5Of = Effect.fnUntraced(function* ({
        attachmentKey,
        stamp,
      }: {
        readonly attachmentKey: string;
        readonly stamp: FileStamp;
      }) {
        const itemID = yield* attachmentIDOf(attachmentKey);
        const held = yield* madeStore;
        if (itemID === undefined || held === null) return null;
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        return yield* onStore(held, (db) =>
          storedMd5(db, { sourceID, itemID, ...stamp }),
        );
      }, Effect.scoped);

      const recordParts = Effect.fnUntraced(function* (textID: number) {
        const held = yield* madeStore;
        return held === null
          ? []
          : yield* onStore(held, (db) => storedParts(db, textID));
      });

      const pagesOf = Effect.fnUntraced(function* ({
        itemID,
        first,
        end,
        maxCharacters,
      }: PdfPagesRequest) {
        const pages: LogicalPage[] = [];
        const found = yield* heldText(itemID);
        if (found === null) return pages;
        const { held, text } = found;
        let length = 0;
        while (first + pages.length < end && length < maxCharacters) {
          const more = yield* onStore(held, (db) =>
            viewsOfPart(db, text, {
              first: first + pages.length,
              end,
              inflate,
            }),
          );
          if (more.length === 0) break;
          pages.push(...more);
          for (const { blocks } of more)
            for (const block of blocks) length += block.text.length;
        }
        return pages;
      });

      return PdfTexts.of({
        library: Effect.gen(function* () {
          if (reading === "none") reading = "listing";
          const held = yield* store;
          if (held === null) return null;
          yield* announceReading;
          const client = yield* connection.borrow;
          const sourceID = yield* sourceIDOf(client);
          const pdfs = yield* read(client, getPdfAttachments);
          const nowMs = yield* Clock.currentTimeMillis;
          const texts = yield* onStore(held, (db) =>
            syncAttachments(db, { sourceID, nowMs }, pdfs),
          );
          listedSourceID = sourceID;
          yield* inBackground(index(held));
          return pdfs.map((pdf, at): LibraryPdf => ({
            ...pdf,
            held: texts[at]!,
          }));
        }).pipe(Effect.scoped, Effect.withSpan("PdfTexts.library")),
        stored: Effect.gen(function* () {
          reading = "none";
          if (!storePath()) return null;
          const held = yield* madeStore;
          if (held === null) return { searchable: 0, unindexed: 0 };
          // A new version of ZotLit can ask for a new index. An index run in progress also takes these texts, so this call starts no second run.
          yield* inBackground(
            settle(held).pipe(indexing.withPermitsIfAvailable(1)),
          );
          const client = yield* connection.borrow;
          const sourceID = yield* sourceIDOf(client);
          const nowMs = yield* Clock.currentTimeMillis;
          return yield* onStore(held, (db) => {
            // A vault that only searches also uses its texts.
            markSourceUsed(db, { sourceID, nowMs });
            return held.counts.stored(sourceID);
          });
        }).pipe(Effect.scoped, Effect.withSpan("PdfTexts.stored")),
        bytes: Effect.gen(function* () {
          const held = yield* madeStore;
          if (held === null) return 0;
          return yield* onStore(held, (db) =>
            holdsTexts(db) ? storeBytes(storePath()!) : 0,
          );
        }).pipe(Effect.withSpan("PdfTexts.bytes")),
        deleteAll: Effect.gen(function* () {
          const held = yield* madeStore;
          if (held === null) return;
          yield* onStore(held, (db) => {
            listedSourceID = null;
            deletePdfTexts(db);
          });
        }).pipe(Effect.withSpan("PdfTexts.deleteAll")),
        keep: Effect.fn("PdfTexts.keep")(function* (
          given: PdfTextFile,
          record: PdfTextRecord | undefined,
        ) {
          const held = yield* store;
          if (held === null) return null;
          const parts = yield* Effect.forEach(
            record?.parts ?? [],
            (part) => onStore(held, () => deflate(part)),
            { concurrency: 1 },
          );
          const text = yield* onStore(held, (db) => {
            // Null also after a delete of the texts: this PDF was read before it.
            if (listedSourceID === null) return null;
            const file = { ...given, sourceID: listedSourceID };
            if (record !== undefined)
              keepPdfText(db, file, { ...record, parts });
            return keepKnownFile(db, file);
          });
          if (text !== null) textsRevision++;
          yield* index(held);
          return text;
        }),
        progress: Effect.fn("PdfTexts.progress")(function* (
          pdfs: readonly PdfFileState[],
        ) {
          reading = pdfs;
          yield* releaseCitable;
          yield* announceSettled;
          const held = yield* madeStore;
          const sourceID = listedSourceID;
          if (held === null || sourceID === null) return null;
          return yield* onStore(held, () => held.counts.listed(sourceID, pdfs));
        }),
        whileQuery: Effect.fn("PdfTexts.whileQuery")(
          <A, E, R>(query: Effect.Effect<A, E, R>) =>
            Effect.acquireUseRelease(
              Effect.suspend(() => {
                queries++;
                return noQuery.close;
              }),
              () => query,
              () =>
                Effect.suspend(() =>
                  --queries === 0 ? noQuery.open : Effect.void,
                ),
            ),
        ),
        find: Effect.fn("PdfTexts.find")((request: SearchRequest) =>
          find(request).pipe(Effect.catch(indexFailed(request.kinds))),
        ),
        marks: Effect.fn("PdfTexts.marks")((request: MarksRequest) =>
          marks(request).pipe(
            Effect.orElseSucceed(() => request.units.map(() => NO_PAGE_MARKS)),
          ),
        ),
        facts: Effect.fn("PdfTexts.facts")(facts),
        outline: Effect.fn("PdfTexts.outline")(outline),
        unoutlined: Effect.fn("PdfTexts.unoutlined")(unoutlined),
        storedMd5: Effect.fn("PdfTexts.storedMd5")(md5Of),
        recordParts: Effect.fn("PdfTexts.recordParts")(recordParts),
        pages: Effect.fn("PdfTexts.pages")(pagesOf),
        citingPaperCounts: Effect.fn("PdfTexts.citingPaperCounts")(
          citingPaperCounts,
        ),
        citingPapers: Effect.fn("PdfTexts.citingPapers")(citingPapers),
        citationPlaces: Effect.fn("PdfTexts.citationPlaces")(citationPlaces),
        citations: Effect.fn("PdfTexts.citations")((request) =>
          citations(request).pipe(
            Effect.catch((error) => citationsFailed(error)),
          ),
        ),
        changes: Stream.fromPubSub(events),
        configure: Effect.fn("PdfTexts.configure")(function* (
          next: ReadsConfig,
        ) {
          const file = fileConfigOf(next);
          const same =
            config?.databasePath === file?.databasePath &&
            config?.searchIndex?.library === file?.searchIndex?.library &&
            config?.searchIndex?.version === file?.searchIndex?.version &&
            config?.searchIndex?.pdfTextPath === file?.searchIndex?.pdfTextPath;
          config = file;
          if (!same) yield* close;
        }),
      });
    }),
  );
