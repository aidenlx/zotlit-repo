import type {
  DbUnavailable,
  FileReadsConfig,
  LibraryPdf,
  PdfPagesRequest,
  PdfTextFacts,
  PdfTextFile,
  PdfTextRecord,
  ReadsConfig,
} from "#contract/rpc.ts";
import type { PdfTextProgress, PdfTextsLayer } from "#worker/pdf-texts.ts";
import {
  Array as Arr,
  Clock,
  Effect,
  Latch,
  Layer,
  Queue,
  Scope,
  Semaphore,
} from "effect";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import {
  getPagesOfPapers,
  getPapersOfHits,
  getPdfAttachments,
  getPdfsOfPapers,
} from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import type { CitableLibrary, PageMarks } from "@zotlit/db/pdf-text";
import {
  countSearchablePdfs,
  deletePdfTexts,
  holdsTexts,
  markSourceUsed,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  labelFromField,
  matchingPages,
  openPdfTextStore,
  pageMarks,
  readCitableLibrary,
  settleCitations,
  storedLabels,
  storedOutline,
  storedText,
  textsOfPart,
} from "@zotlit/db/pdf-text";
import type { UnitQuery } from "@zotlit/db/search";
import {
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { TEXT_START, UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
  MarksRequest,
  SearchIndexState,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";
import { foundNothing } from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { fileConfigOf } from "#contract/rpc.ts";
import { Connection, read, toDbUnavailable } from "#worker/connection.ts";
import { NO_PAGE_MARKS, PdfTexts } from "#worker/pdf-texts.ts";
import { indexFailed } from "#worker/unit-search.ts";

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

interface Store {
  readonly sqlite: DatabaseSync;
  readonly db: ZoteroWriteDatabase;
}

function openStore(config: FileReadsConfig): Store | null {
  const { searchIndex } = config;
  if (!searchIndex?.pdfTextPath) return null;
  mkdirSync(dirname(searchIndex.pdfTextPath), { recursive: true });
  const sqlite = new DatabaseSync(searchIndex.pdfTextPath, {
    allowExtension: true,
    readBigInts: true,
  });
  try {
    loadSearchTokenizer(sqlite, searchIndex.library);
    sqlite.exec(PRAGMAS);
    const db = connectClient(sqlite);
    openPdfTextStore(db, searchIndex.version);
    return { sqlite, db };
  } catch (cause) {
    sqlite.close();
    throw cause;
  }
}

const storeBytes = (path: string): number =>
  ["", "-wal", "-shm"].reduce(
    (sum, suffix) =>
      sum + (statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0),
    0,
  );

/** "listing": the reading of the PDFs has no count yet. */
type Reading = "none" | "listing" | PdfTextProgress;

function pagesState(reading: Reading): SearchIndexState {
  if (reading === "listing") return { _tag: "Ready", updating: true };
  return reading === "none" || reading.done >= reading.total
    ? { _tag: "Ready", updating: false }
    : { _tag: "Building", ...reading };
}

/** A file can give a page an empty label or "-". */
const NO_LABEL = /^[\s-]*$/u;

const labelOf = (
  {
    printed,
    fallback,
    pageIndex,
    pageCount,
  }: Pick<PageMarks, "printed" | "fallback" | "pageIndex" | "pageCount">,
  field: string | undefined,
): string | null =>
  printed ??
  (field === undefined
    ? null
    : labelFromField(field, { pageIndex, pageCount })) ??
  fallback;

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
      /** For the PDFs that the Reader still reads. A client reads one copy of the database, and a refresh gives a new client. */
      let citable: {
        readonly client: ZoteroDatabase;
        readonly sourceID: string;
        readonly library: CitableLibrary;
      } | null = null;
      const citationsDue = yield* Queue.sliding<void>(1);
      const noQuery = yield* Latch.make(true);
      let queries = 0;

      const close = Effect.sync(() => {
        opened?.sqlite.close();
        opened = null;
        if (reading !== "none") reading = "listing";
        listedSourceID = null;
        citable = null;
      });
      yield* Effect.addFinalizer(() => close);

      const store = Effect.try({
        try: () => (opened ??= config && openStore(config)),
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

      /** Null when the store closes before the last step. */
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

      const index = (held: Store) =>
        runSteps(held, settleTexts(held.db, inflate)).pipe(
          indexing.withPermits(1),
          Effect.ensuring(Queue.offer(citationsDue, undefined)),
        );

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
        const state = pagesState(reading);
        if (state._tag === "Ready" && !state.updating) citable = null;
      });

      const cite = Effect.gen(function* () {
        const held = yield* madeStore;
        if (held === null) return;
        const source = yield* citableLibrary(held);
        if (source !== null)
          yield* runSteps(held, settleCitations(held.db, source, inflate));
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
        return unitQuery(terms, tokens, { start: TEXT_START });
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
            : yield* read(client, (c) => getPdfsOfPapers(c, within));
        const { hasMore, rows } = yield* onStore(held, (db) =>
          query === null
            ? { hasMore: false, rows: [] }
            : matchingPages(db, sourceID, {
                match: unitMatch(query),
                limit: UNIT_WINDOW,
                attachmentIDs: files,
              }),
        );
        const attachments = [
          ...new Map(rows.map((row) => [row.itemID, row])).values(),
        ];
        const papers = yield* read(client, (c) =>
          getPapersOfHits(c, { attachments, libraryIDs, hit }),
        );
        return {
          hits: rows.flatMap(({ itemID, libraryID, key, pageIndex }) => {
            const parentItemID = papers.get(itemID);
            return parentItemID === undefined
              ? []
              : [
                  {
                    kind: "page" as const,
                    key,
                    libraryID,
                    itemID,
                    attachmentID: itemID,
                    parentItemID,
                    pageIndex,
                  },
                ];
          }),
          indexes: [
            {
              index: "pages" as const,
              state: pagesState(reading),
              cut: hasMore || (query?.cut ?? false),
              ...(query?.longPhrase && { longPhrase: true as const }),
              ...(query?.droppedTerms && { droppedTerms: true as const }),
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
        return units.map(({ itemID }, at): UnitMarks => {
          const page = found[at];
          return page
            ? {
                pageLabel: labelOf(page, fields.get(itemID)),
                pageIndex: page.pageIndex,
                fields: [
                  { field: "page", text: page.text, ranges: page.ranges },
                ],
              }
            : NO_PAGE_MARKS;
        });
      }, Effect.scoped);

      const facts = Effect.fnUntraced(function* (
        itemID: number,
      ): Effect.fn.Return<PdfTextFacts, DbUnavailable, Scope.Scope> {
        if (!storePath()) return null;
        const held = yield* madeStore;
        if (held === null) return { _tag: "Unread" };
        const client = yield* connection.borrow;
        const sourceID = yield* sourceIDOf(client);
        const field = yield* read(client, (c) => getPagesOfPapers(c, [itemID]));
        return yield* onStore(held, (db): PdfTextFacts => {
          const text = storedText(db, sourceID, itemID);
          if (text === null) return { _tag: "Unread" };
          const { pageCount, textPages } = text;
          return {
            _tag: "Read",
            pageCount,
            textPages,
            pageLabels: storedLabels(db, text).map((stored, pageIndex) => {
              const label = labelOf(
                { ...stored, pageIndex, pageCount },
                field.get(itemID),
              );
              return label !== null && NO_LABEL.test(label) ? null : label;
            }),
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
        return text && { held, text };
      }, Effect.scoped);

      const outline = Effect.fnUntraced(function* (itemID: number) {
        const found = yield* heldText(itemID);
        if (found === null) return [];
        return yield* onStore(found.held, (db) =>
          storedOutline(db, found.text, inflate),
        );
      });

      const pageTexts = Effect.fnUntraced(function* ({
        itemID,
        first,
        end,
        maxCharacters,
      }: PdfPagesRequest) {
        const texts: string[] = [];
        const found = yield* heldText(itemID);
        if (found === null) return texts;
        const { held, text } = found;
        let length = 0;
        while (first + texts.length < end && length < maxCharacters) {
          const more = yield* onStore(held, (db) =>
            textsOfPart(db, text, {
              first: first + texts.length,
              end,
              inflate,
            }),
          );
          if (more.length === 0) break;
          texts.push(...more);
          length += more.join("").length;
        }
        return texts;
      });

      return PdfTexts.of({
        library: Effect.gen(function* () {
          if (reading === "none") reading = "listing";
          const held = yield* store;
          if (held === null) return null;
          const client = yield* connection.borrow;
          const sourceID = yield* sourceIDOf(client);
          const pdfs = yield* read(client, getPdfAttachments);
          const nowMs = yield* Clock.currentTimeMillis;
          const texts = yield* onStore(held, (db) =>
            syncAttachments(db, { sourceID, nowMs }, pdfs),
          );
          listedSourceID = sourceID;
          yield* index(held).pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "The text of the PDFs could not be indexed",
              ).pipe(
                Effect.annotateLogs({ failure: failureFacts(error) }),
                withLogCategory("zotero-reads", "pdf-texts"),
              ),
            ),
            Effect.forkIn(scope),
          );
          return pdfs.map((pdf, at): LibraryPdf => ({
            ...pdf,
            held: texts[at]!,
          }));
        }).pipe(Effect.scoped, Effect.withSpan("PdfTexts.library")),
        stored: Effect.gen(function* () {
          reading = "none";
          if (!storePath()) return null;
          const held = yield* madeStore;
          if (held === null) return 0;
          // A new version of ZotLit can ask for a new index.
          yield* index(held);
          const client = yield* connection.borrow;
          const sourceID = yield* sourceIDOf(client);
          const nowMs = yield* Clock.currentTimeMillis;
          return yield* onStore(held, (db) => {
            // A vault that only searches also uses its texts.
            markSourceUsed(db, { sourceID, nowMs });
            return countSearchablePdfs(db, sourceID);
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
          yield* index(held);
          return text;
        }),
        progress: Effect.fn("PdfTexts.progress")((next: PdfTextProgress) =>
          Effect.suspend(() => {
            reading = next;
            return releaseCitable;
          }),
        ),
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
        pageTexts: Effect.fn("PdfTexts.pageTexts")(pageTexts),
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
