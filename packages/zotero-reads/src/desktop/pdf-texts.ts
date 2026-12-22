import type {
  DbUnavailable,
  FileReadsConfig,
  LibraryPdf,
  PdfTextFile,
  PdfTextRecord,
  ReadsConfig,
} from "#contract/rpc.ts";
import type { PdfTextProgress, PdfTextsLayer } from "#worker/pdf-texts.ts";
import { Array as Arr, Effect, Layer, Scope, Semaphore } from "effect";
import { mkdirSync } from "node:fs";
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
import type { PageMarks } from "@zotlit/db/pdf-text";
import {
  followAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  labelFromField,
  matchingPages,
  openPdfTextStore,
  pageMarks,
} from "@zotlit/db/pdf-text";
import type { UnitQuery } from "@zotlit/db/search";
import {
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { UNIT_WINDOW } from "@zotlit/db/search/limits";
import type {
  MarksRequest,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";
import { foundNothing } from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { fileConfigOf } from "#contract/rpc.ts";
import { Connection, read, toDbUnavailable } from "#worker/connection.ts";
import { NO_PAGE_MARKS, PdfTexts } from "#worker/pdf-texts.ts";
import { indexFailed } from "#worker/unit-search.ts";

/** Another window can write to the store. Its longest write is the record of one book. */
const PRAGMAS = `
  pragma journal_mode = wal;
  pragma synchronous = normal;
  pragma busy_timeout = 5000;`;

/** The pages that one turn of the worker reads for marks. */
const MARK_PAGES_PER_TURN = 20;

// A phone reads the same bytes with DecompressionStream("deflate-raw").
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

const labelOf = (
  { printed, other, pageIndex, pageCount }: PageMarks,
  field: string | undefined,
): string | null =>
  printed ??
  (field === undefined
    ? null
    : labelFromField(field, { pageIndex, pageCount })) ??
  other;

export const layerPdfTexts = (initial: FileReadsConfig | null): PdfTextsLayer =>
  Layer.effect(PdfTexts)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      const scope = yield* Scope.Scope;
      const indexing = yield* Semaphore.make(1);
      let config = initial;
      let opened: Store | null = null;
      let progress: PdfTextProgress | null = null;
      /** The source of the last list of PDFs, which the files to keep are from. */
      let listed: string | null = null;

      const close = Effect.sync(() => {
        opened?.sqlite.close();
        opened = null;
        progress = null;
        listed = null;
      });
      yield* Effect.addFinalizer(() => close);

      const store = Effect.try({
        try: () => (opened ??= config && openStore(config)),
        catch: toDbUnavailable,
      });

      // After a change of the config, the connection still gives the old database for a time.
      const sourceOf = (client: ZoteroDatabase) =>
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

      const index = Effect.fnUntraced(function* (held: Store) {
        const steps = settleTexts(held.db, inflate);
        while (
          held.sqlite.isOpen &&
          !(yield* onStore(held, () => steps.next())).done
        );
      }, indexing.withPermits(1));

      const queryOf = Effect.fnUntraced(function* (
        held: Store,
        terms: SearchRequest["terms"],
      ): Effect.fn.Return<UnitQuery | null, DbUnavailable> {
        const tokens = yield* onStore(held, (db) =>
          unitTokens(db, terms.flat().map(unitTermText)),
        );
        return unitQuery(terms, tokens);
      });

      const find = Effect.fnUntraced(function* (request: SearchRequest) {
        const held = yield* store;
        const { kinds, within, libraryIDs, hit } = request;
        if (held === null)
          return foundNothing(kinds, { _tag: "Unavailable", reason: "index" });
        const query = yield* queryOf(held, request.terms);
        const client = yield* connection.borrow;
        const source = yield* sourceOf(client);
        const files =
          within === undefined
            ? null
            : yield* read(client, (c) => getPdfsOfPapers(c, within));
        const { more, rows } = yield* onStore(held, (db) =>
          query === null
            ? { more: false, rows: [] }
            : matchingPages(db, source, {
                match: unitMatch(query),
                limit: UNIT_WINDOW,
                within: files,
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
              state:
                progress !== null && progress.done < progress.total
                  ? { _tag: "Building" as const, ...progress }
                  : { _tag: "Ready" as const, updating: progress === null },
              cut: more || (query?.cut ?? false),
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
        const held = yield* store;
        const query = held && (yield* queryOf(held, terms));
        if (held === null || query === null)
          return units.map(() => NO_PAGE_MARKS);
        const client = yield* connection.borrow;
        const source = yield* sourceOf(client);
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
              pageMarks(db, source, {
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

      return PdfTexts.of({
        library: Effect.gen(function* () {
          const held = yield* store;
          if (held === null) return null;
          const client = yield* connection.borrow;
          const source = yield* sourceOf(client);
          const pdfs = yield* read(client, getPdfAttachments);
          const texts = yield* onStore(held, (db) =>
            followAttachments(db, source, pdfs),
          );
          listed = source;
          yield* index(held).pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "The text of the PDFs could not be indexed",
              ).pipe(
                Effect.annotateLogs({ problem: error.message }),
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
        keep: Effect.fn("PdfTexts.keep")(function* (
          given: PdfTextFile,
          record: PdfTextRecord | undefined,
        ) {
          const held = yield* store;
          if (held === null || listed === null) return null;
          const file = { ...given, source: listed };
          if (record !== undefined) {
            const parts = yield* Effect.forEach(
              record.parts,
              (part) => onStore(held, () => deflate(part)),
              { concurrency: 1 },
            );
            yield* onStore(held, (db) =>
              keepPdfText(db, file, { ...record, parts }),
            );
          }
          const text = yield* onStore(held, (db) => keepKnownFile(db, file));
          yield* index(held);
          return text;
        }),
        progress: Effect.fn("PdfTexts.progress")((next: PdfTextProgress) =>
          Effect.sync(() => {
            progress = next;
          }),
        ),
        find: Effect.fn("PdfTexts.find")((request: SearchRequest) =>
          find(request).pipe(Effect.catch(indexFailed(request.kinds))),
        ),
        marks: Effect.fn("PdfTexts.marks")((request: MarksRequest) =>
          marks(request).pipe(
            Effect.orElseSucceed(() => request.units.map(() => NO_PAGE_MARKS)),
          ),
        ),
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
