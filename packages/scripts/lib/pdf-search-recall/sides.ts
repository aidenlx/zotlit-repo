import { Effect } from "effect";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { bodyWithLines, linesOfPages } from "@zotlit/db/__fixtures__/page-text";
import { connectClient } from "@zotlit/db/client/node";
import type { PageFacts, PageStructureRecord } from "@zotlit/db/pdf-record";
import { encodeRecord } from "@zotlit/db/pdf-record";
import {
  keepPdfText,
  openPdfTextStore,
  pdfCounter,
  settleTexts,
} from "@zotlit/db/pdf-text";
import { PAGE_TEXTS } from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { parseSearch } from "@zotlit/shared/search-string";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";
import { makePdfTextsCore } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";

import { withEachLineShown } from "#pdf-search-recall/labels";

export interface FoundPage {
  readonly code: string;
  readonly page: number;
}

export interface Side extends Disposable {
  readonly search: (text: string) => Promise<readonly FoundPage[]>;
}

export interface SourcePdf {
  readonly code: string;
  readonly record: PageStructureRecord;
}

const SOURCE = "recall";
const TOKENIZER = 1;
const inflate = (data: Uint8Array) => inflateRawSync(data).toString("utf8");

function openDatabase(): DatabaseSync {
  const library = hostLibrary();
  if (library === null)
    throw new Error(
      "The Search Tokenizer library of this computer is missing. Get it with: node packages/search-tokenizer/scripts/tokenizer-build.ts",
    );
  const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, library);
  return sqlite;
}

const attachmentOf = (at: number) => ({
  itemID: 2 * at + 2,
  libraryID: 1,
  key: `PDF${String(at).padStart(5, "0")}`,
});

function indexPdfs(db: ZoteroWriteDatabase, pdfs: readonly SourcePdf[]): void {
  openPdfTextStore(db, TOKENIZER);
  for (const [at, { code, record }] of pdfs.entries())
    keepPdfText(
      db,
      {
        ...attachmentOf(at),
        sourceID: SOURCE,
        size: 1,
        modifiedMs: 1,
        md5: code,
      },
      {
        parts: encodeRecord(record).map((part) => deflateRawSync(part)),
        pageCount: record.pages.length,
        textPages: record.pages.length,
      },
    );
  settleTexts(db, { tokenizer: TOKENIZER, inflate }).toArray();
}

function searchIn(
  store: DatabaseSync,
  pdfs: readonly SourcePdf[],
): Side["search"] {
  const zotero = new DatabaseSync(":memory:");
  createFixtureSchema(zotero);
  const client = connectClient(zotero);
  const rows = JSON.stringify(pdfs.map((_, at) => attachmentOf(at)));
  zotero
    .prepare(
      "insert into items (itemID, libraryID, key) select value ->> 'itemID', 1, value ->> 'key' from json_each(?)",
    )
    .run(rows);
  zotero
    .prepare(
      "insert into itemAttachments (itemID, parentItemID) select value ->> 'itemID', (value ->> 'itemID') - 1 from json_each(?)",
    )
    .run(rows);
  const codes = new Map(
    pdfs.map(({ code }, at) => [attachmentOf(at).itemID, code]),
  );
  const db = connectClient(store);
  const { find } = makePdfTextsCore({
    borrow: Effect.succeed(client),
    store: Effect.succeed({ db, counts: pdfCounter(db, TOKENIZER) }),
    sourceIDOf: () => Effect.succeed(SOURCE),
    inflate,
    reading: () => "none",
  });
  return async (text) => {
    const { hits } = await Effect.runPromise(
      find({
        terms: parseSearch(text, []).terms,
        kinds: ["page"],
        libraryIDs: [1],
        hit: null,
      }),
    );
    return hits.map(({ itemID, pageIndex }) => ({
      code: codes.get(itemID)!,
      page: pageIndex!,
    }));
  };
}

export function withStructure(pdfs: readonly SourcePdf[]): Side {
  const store = openDatabase();
  indexPdfs(connectClient(store), pdfs);
  return {
    search: searchIn(store, pdfs),
    [Symbol.dispose]: () => store.close(),
  };
}

const EMPTY_PAGE: PageFacts = { status: "failed" };
const spacedPages = (pages: readonly PageFacts[]) =>
  pages.flatMap((page) => [page, EMPTY_PAGE]);
const spacedIndex = (page: number) => 2 * page;
const unspacedIndex = (page: number) => page / 2;

export function withoutStructure(sources: readonly SourcePdf[]): Side {
  const pdfs = sources.map(({ code, record }) => ({
    code,
    record: { ...record, pages: record.pages.map(withEachLineShown) },
  }));
  const store = openDatabase();
  const db = connectClient(store);
  indexPdfs(
    db,
    pdfs.map(({ code, record }) => ({
      code,
      record: {
        ...record,
        pageLabels: null,
        detectedLabels: null,
        pages: spacedPages(record.pages),
      },
    })),
  );
  const pages = pdfs.flatMap(({ code, record }) =>
    linesOfPages(record.pages).map(({ hyphens }, page) => {
      const lines = { furniture: [], hyphens, runsInAt: null, runsOnAt: null };
      return {
        code,
        pageIndex: spacedIndex(page),
        lines: JSON.stringify(lines),
        text: bodyWithLines(record.pages[page]!, lines).body,
      };
    }),
  );
  store.exec("begin");
  store.exec(
    "create temp table allLines (pageID integer primary key, lines text, text text)",
  );
  store
    .prepare(
      `insert into allLines
        select u.pageID, value ->> 'lines', value ->> 'text'
        from json_each(?)
        join pdfText as t on t.md5 = value ->> 'code'
        join pageUnit as u on u.textID = t.textID and u.pageIndex = value ->> 'pageIndex'`,
    )
    .run(JSON.stringify(pages));
  store.exec(
    "update pageUnit set lines = a.lines from allLines as a where a.pageID = pageUnit.pageID",
  );
  for (const name of [PAGE_TEXTS.words, PAGE_TEXTS.ends])
    store.exec(`insert into ${name} (${name}) values ('delete-all');
      insert into ${name} (rowid, text) select pageID, text from allLines where text <> ''`);
  store.exec("commit");
  const search = searchIn(store, pdfs);
  return {
    search: async (text) =>
      (await search(text)).map(({ code, page }) => ({
        code,
        page: unspacedIndex(page),
      })),
    [Symbol.dispose]: () => store.close(),
  };
}
