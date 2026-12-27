import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";

import { sql } from "@zotlit/sqlite";

import { PAGE_INDEX_DDL, PDF_TEXT_DDL } from "./ddl.ts";
import { pageLabels, printedLabels } from "./page-label.ts";
import type { PageSource } from "./page-source.ts";
import { decodeShownPages, holdLast, STEP_PAGES } from "./page-source.ts";
import {
  indexedPage,
  PAGE_RULES_VERSION,
  pageBody,
  pageLines,
  pagesOverPageEnd,
} from "./page-text.ts";
import { clearPages } from "./sql/clearPages.sql";
import { clearParts } from "./sql/clearParts.sql";
import { countPdfs } from "./sql/countPdfs.sql";
import { countStoredPdfs } from "./sql/countStoredPdfs.sql";
import { dateSources } from "./sql/dateSources.sql";
import { expireMatchesOfText } from "./sql/expireMatchesOfText.sql";
import { expirePages } from "./sql/expirePages.sql";
import { expireRules } from "./sql/expireRules.sql";
import { expireUnusedText } from "./sql/expireUnusedText.sql";
import { filesOf } from "./sql/filesOf.sql";
import { forgetCitations } from "./sql/forgetCitations.sql";
import { forgetFiles } from "./sql/forgetFiles.sql";
import { forgetText } from "./sql/forgetText.sql";
import { hasAnyText } from "./sql/hasAnyText.sql";
import { keepRules } from "./sql/keepRules.sql";
import { md5OfFile } from "./sql/md5OfFile.sql";
import { partsAt } from "./sql/partsAt.sql";
import { pdfTextMeta } from "./sql/pdfTextMeta.sql";
import { rulesOf } from "./sql/rulesOf.sql";
import { storeTables } from "./sql/storeTables.sql";
import { textByHash } from "./sql/textByHash.sql";
import { textOfOldTokenizer } from "./sql/textOfOldTokenizer.sql";
import type { TextsOfSourceRow } from "./sql/textsOfSource.sql";
import { textsOfSource } from "./sql/textsOfSource.sql";
import { textWithOldRules } from "./sql/textWithOldRules.sql";
import { unusedTexts } from "./sql/unusedTexts.sql";
import { useSource } from "./sql/useSource.sql";
import { writeFile } from "./sql/writeFile.sql";
import { writePage } from "./sql/writePage.sql";
import { writePart } from "./sql/writePart.sql";
import { writePdfTextMeta } from "./sql/writePdfTextMeta.sql";
import { writeText } from "./sql/writeText.sql";

import { DATABASE_STATE } from "#client/database-state.ts";
import {
  decodeRecord,
  DOCUMENT_PART,
  partOfPage,
  RECORD_VERSION,
} from "#pdf-record/index.ts";
import { hasShapeOf } from "#search/table-shape.ts";
import { deleteTexts, insertTexts, PAGE_TEXTS } from "#search/text-index.ts";

export interface PdfAttachment {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
}

export interface FileStamp {
  readonly size: number;
  readonly modifiedMs: number;
}

export interface PdfFile extends PdfAttachment, FileStamp {
  readonly sourceID: string;
  readonly md5: string;
}

export interface SourceUse {
  readonly sourceID: string;
  readonly nowMs: number;
}

/** No part: the Reader cannot read the file. */
export interface StoredRecord {
  /** The parts of `encodeRecord`, in their order. Each is raw deflate: a phone reads it with DecompressionStream("deflate-raw"). */
  readonly parts: readonly Uint8Array[];
  readonly pageCount: number;
  readonly textPages: number;
}

export const inOneWrite = <A>(
  db: ZoteroWriteDatabase,
  write: (tx: ZoteroWriteDatabase) => A,
): A => db.transaction(write, { immediate: true });

/** `pdfSource` comes last: `forgetOldLibraries` reads it to delete from the others. */
const SOURCE_TABLES = ["pdfCitation", "pdfCitableItem", "pdfFile", "pdfSource"];

const TEXT_TABLES = ["pageUnit", "pdfTextPart", "pdfText", ...SOURCE_TABLES];

const STORE_TABLES = [...TEXT_TABLES, "pageIndex", "pdfTextMeta"];

export function openPdfTextStore(
  db: ZoteroWriteDatabase,
  tokenizer: number,
): void {
  inOneWrite(db, (tx) => {
    if (tx.get(storeTables())!.count === 0) {
      for (const table of STORE_TABLES)
        tx.run(sql`drop table if exists ${sql.identifier(table)}`);
      for (const statement of PDF_TEXT_DDL) tx.run(statement);
    }
    const held = tx.get(pdfTextMeta({ key: "tokenizer" }))?.value ?? 0;
    // Another window can have a newer tokenizer. Its index stays only with the tables of this build: one with other columns can refuse a page of this build.
    if (held >= tokenizer && hasShapeOf(tx, PAGE_INDEX_DDL)) return;
    for (const table of [PAGE_TEXTS.words, PAGE_TEXTS.ends, "pageUnit"])
      tx.run(sql`drop table if exists ${sql.identifier(table)}`);
    for (const statement of PAGE_INDEX_DDL) tx.run(statement);
    tx.run(expireRules());
    tx.run(writePdfTextMeta({ key: "tokenizer", value: tokenizer }));
  });
}

/** A drive that is away for a holiday keeps its texts. */
const UNUSED_SOURCE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function forgetOldLibraries(db: ZoteroDatabase, nowMs: number): void {
  const before = nowMs - UNUSED_SOURCE_DAYS * DAY_MS;
  db.run(dateSources({ usedMs: nowMs }));
  for (const table of SOURCE_TABLES)
    db.run(sql`delete from ${sql.identifier(table)} where sourceID in (
      select sourceID from pdfSource where usedMs < ${before})`);
}

/**
 * Forgets the files of all other attachments and of each source out of use;
 * `settleTexts` then forgets the texts with no file. Null for an attachment
 * that must be read.
 */
export function syncAttachments(
  db: ZoteroWriteDatabase,
  { sourceID, nowMs }: SourceUse,
  attachments: readonly PdfAttachment[],
): (FileStamp | null)[] {
  return inOneWrite(db, (tx) => {
    markSourceUsed(tx, { sourceID, nowMs });
    forgetOldLibraries(tx, nowMs);
    const files = new Map(
      tx.all(filesOf({ sourceID })).map((file) => [file.itemID, file]),
    );
    const held = attachments.map(({ itemID, libraryID, key }) => {
      const file = files.get(itemID);
      if (file?.key !== key || file.libraryID !== libraryID) return null;
      files.delete(itemID);
      return file.version === RECORD_VERSION
        ? { size: file.size, modifiedMs: file.modifiedMs }
        : null;
    });
    if (files.size > 0) {
      const gone = { sourceID, itemIDs: JSON.stringify([...files.keys()]) };
      tx.run(forgetFiles(gone));
      tx.run(forgetCitations(gone));
    }
    return held;
  });
}

export interface FileOfText extends FileStamp {
  readonly itemID: number;
  readonly key: string;
}

export const filesOfTexts = (
  db: ZoteroDatabase,
  sourceID: string,
): FileOfText[] => db.all(filesOf({ sourceID }));

export function markSourceUsed(
  db: ZoteroDatabase,
  { sourceID, nowMs }: SourceUse,
): void {
  db.run(useSource({ sourceID, usedMs: nowMs }));
}

export interface StoredPdfs {
  /** PDFs whose pages a search finds. */
  readonly searchable: number;
  /** PDFs whose text is stored, but whose pages a search finds only after `settleTexts`. */
  readonly unindexed: number;
}

/** Each PDF has one of these states, so the sum is the number of PDFs. */
export interface PdfCounts extends StoredPdfs {
  /** PDFs that ZotLit still reads. One with a changed file counts here, whatever the store has of the earlier file. */
  readonly unread: number;
  /** PDFs with no text, such as scans, and PDFs that the Reader cannot read. */
  readonly noText: number;
  /** PDFs with no stored text whose file is not on this computer. */
  readonly fileMissing: number;
}

export interface PdfFileState {
  readonly itemID: number;
  /** "read": the store has the text of this file. "failed": the Reader did not read it, and the store has no record of that. */
  readonly file: "unread" | "read" | "failed" | "missing";
}

/** Gives the last answer again until a window writes to the store or the key changes. */
export function heldUntilWrite<Key extends readonly unknown[], A>(
  db: ZoteroDatabase,
  read: (...key: Key) => A,
): (...key: Key) => A {
  let held: { readonly state: readonly unknown[]; readonly answer: A } | null =
    null;
  return (...key) => {
    const { version, changes } = db.get(DATABASE_STATE)!;
    const state = [version, changes, ...key];
    if (!held?.state.every((part, at) => part === state[at]))
      held = { state, answer: read(...key) };
    return held.answer;
  };
}

export function pdfCounter(db: ZoteroDatabase, tokenizer: number) {
  const current = {
    version: RECORD_VERSION,
    rules: PAGE_RULES_VERSION,
    tokenizer,
  };
  const stored = heldUntilWrite(
    db,
    (sourceID: string, without: string): StoredPdfs =>
      db.get(countStoredPdfs({ sourceID, without, ...current }))!,
  );
  return {
    stored: (sourceID: string, without: Iterable<number> = []): StoredPdfs =>
      stored(sourceID, JSON.stringify([...without])),
    listed: heldUntilWrite(
      db,
      (sourceID: string, pdfs: readonly PdfFileState[]): PdfCounts => {
        const idsByFile: Partial<Record<PdfFileState["file"], number[]>> = {};
        for (const { itemID, file } of pdfs)
          (idsByFile[file] ??= []).push(itemID);
        return db.get(
          countPdfs({ sourceID, pdfs: JSON.stringify(idsByFile), ...current }),
        )!;
      },
    ),
  };
}
export type PdfCounter = ReturnType<typeof pdfCounter>;

export const holdsTexts = (db: ZoteroDatabase): boolean =>
  db.get(hasAnyText())!.found > 0;

/**
 * Deletes rows and no table or file, because another window can have the store
 * open. The IDs go on, so an index step of that window that holds an ID of a
 * deleted text finds no text.
 */
export function deletePdfTexts(db: ZoteroWriteDatabase): void {
  inOneWrite(db, (tx) => {
    for (const table of [PAGE_TEXTS.words, PAGE_TEXTS.ends]) {
      const name = sql.identifier(table);
      tx.run(sql`insert into ${name} (${name}) values ('delete-all')`);
    }
    for (const table of TEXT_TABLES)
      tx.run(sql`delete from ${sql.identifier(table)}`);
  });
  db.run(sql`vacuum`);
  truncateLog(db);
}

/** The files get smaller only with a checkpoint. */
const truncateLog = (db: ZoteroDatabase) =>
  db.get(sql`pragma wal_checkpoint(truncate)`);

function keepFile(db: ZoteroDatabase, file: PdfFile, textID: number): void {
  db.run(writeFile({ ...file, textID }));
}

/** Null: the store has no record of these bytes. */
export function keepKnownFile(
  db: ZoteroWriteDatabase,
  file: PdfFile,
): FileStamp | null {
  return inOneWrite(db, (tx) => {
    const text = tx.get(textByHash({ md5: file.md5 }));
    if (text?.version !== RECORD_VERSION) return null;
    keepFile(tx, file, text.textID);
    return { size: file.size, modifiedMs: file.modifiedMs };
  });
}

/** Null when the stored text is of a file with another stamp. */
export const storedMd5 = (
  db: ZoteroDatabase,
  file: FileStamp & { readonly sourceID: string; readonly itemID: number },
): string | null => db.get(md5OfFile(file))?.md5 ?? null;

export const pdfsWithText = (
  db: ZoteroDatabase,
  sourceID: string,
): TextsOfSourceRow[] =>
  db.all(textsOfSource({ sourceID, version: RECORD_VERSION }));

/** A record of the same bytes that another window wrote first stays. */
export function keepPdfText(
  db: ZoteroWriteDatabase,
  file: PdfFile,
  { parts, pageCount, textPages }: StoredRecord,
): void {
  inOneWrite(db, (tx) => {
    const known = tx.get(textByHash({ md5: file.md5 }));
    if (known?.version === RECORD_VERSION)
      return keepFile(tx, file, known.textID);
    const { textID } = tx.get(
      writeText({
        md5: file.md5,
        version: RECORD_VERSION,
        pageCount,
        textPages,
      }),
    )!;
    // The pages of an earlier extraction can have the rules of this version.
    tx.run(expirePages({ textID }));
    tx.run(expireMatchesOfText({ textID }));
    tx.run(clearParts({ textID }));
    for (const [part, data] of parts.entries())
      tx.run(writePart({ textID, part, data }));
    keepFile(tx, file, textID);
  });
}

const hasOldRules = (db: ZoteroDatabase, textID: number): boolean =>
  (db.get(rulesOf({ textID }))?.rules ?? PAGE_RULES_VERSION) <
  PAGE_RULES_VERSION;

type StepOutcome = "done" | "more";

function clearStep(
  db: ZoteroDatabase,
  textID: number,
  below: number,
): StepOutcome {
  const pages = db.all(clearPages({ textID, below, limit: STEP_PAGES }));
  const pageIDs = JSON.stringify(pages.map(({ pageID }) => pageID));
  deleteTexts(db, PAGE_TEXTS, sql`(select value from json_each(${pageIDs}))`);
  return pages.length < STEP_PAGES ? "done" : "more";
}

const STEP_FREE_PAGES = 500;

function* returnFreePages(db: ZoteroDatabase): Generator<void, void> {
  const { free } = db.get<{ free: number }>(
    sql`select freelist_count as free from pragma_freelist_count`,
  )!;
  for (let left = free; left > 0; left -= STEP_FREE_PAGES) {
    yield;
    // SQLite frees one page for each row that is read, so read them all.
    db.all(sql.raw(`pragma incremental_vacuum(${STEP_FREE_PAGES})`));
  }
  truncateLog(db);
}

/** A text that gets a file during this work stays, with old rules. */
export function* forgetUnused(db: ZoteroWriteDatabase): Generator<void, void> {
  const unused = db.all(unusedTexts());
  for (const { textID } of unused) {
    let outcome: StepOutcome = "more";
    while (outcome === "more") {
      yield;
      outcome = inOneWrite(db, (tx) => {
        if (tx.get(expireUnusedText({ textID })) === undefined) return "done";
        const cleared = clearStep(tx, textID, PAGE_RULES_VERSION + 1);
        if (cleared === "done") {
          tx.run(clearParts({ textID }));
          tx.run(forgetText({ textID }));
        }
        return cleared;
      });
    }
  }
  if (unused.length > 0) yield* returnFreePages(db);
}

const NO_PAGES: readonly PageFacts[] = [];

const PARTS_AROUND_A_PAGE = 2;

function storedPages(partAt: (part: number) => string | undefined): PageSource {
  const pagesOf = holdLast(PARTS_AROUND_A_PAGE, (part) => {
    const text = partAt(part);
    return text === undefined ? NO_PAGES : decodeShownPages(text);
  });
  return {
    at: (page) => {
      const { part, at } = partOfPage(page);
      return pagesOf(part)[at];
    },
  };
}

/**
 * Each step has at most one transaction. A stop leaves its text marked, and the next run
 * goes on with it. A page that another window wrote with this tokenizer or a newer one stays.
 */
export function* settleTexts(
  db: ZoteroWriteDatabase,
  {
    tokenizer,
    inflate,
  }: {
    readonly tokenizer: number;
    readonly inflate: (data: Uint8Array) => string;
  },
): Generator<void, void> {
  yield* forgetUnused(db);
  for (;;) {
    const version = RECORD_VERSION;
    const withOldRules = db.get(
      textWithOldRules({ version, rules: PAGE_RULES_VERSION }),
    );
    const next =
      withOldRules ?? db.get(textOfOldTokenizer({ version, tokenizer }));
    if (next === undefined) return;
    const { textID } = next;
    if (withOldRules === undefined) {
      yield;
      inOneWrite(db, (tx) => {
        tx.run(expirePages({ textID }));
        tx.run(keepRules({ textID, rules: 0 }));
      });
    }
    const partAt = (part: number) => {
      const row = db.get(partsAt({ parts: JSON.stringify([[textID, part]]) }));
      return row && inflate(row.data);
    };
    const pages = storedPages(partAt);
    const printed = yield* printedLabels(pages);
    const document = partAt(DOCUMENT_PART);
    const labels =
      document === undefined
        ? []
        : pageLabels(printed, decodeRecord([document]));
    const lines = yield* pageLines(pages, printed);
    const bodyAt = holdLast(2, (at) => {
      const page = pages.at(at);
      return page === undefined ? "" : pageBody(page, lines[at]!);
    });
    const bodiesOverPageEnd = (at: number) => {
      const page = pages.at(at);
      const nextPage = pages.at(at + 1);
      if (page === undefined || nextPage === undefined) return null;
      const over = pagesOverPageEnd(
        { page, lines: lines[at]! },
        { page: nextPage, lines: lines[at + 1]! },
      );
      if (over === null) return null;
      const [body, next] = over.map(({ page, lines }) => pageBody(page, lines));
      return { body: body!, next: next! };
    };
    let outcome: StepOutcome = "more";
    while (outcome === "more") {
      yield;
      outcome = inOneWrite(db, (tx) =>
        hasOldRules(tx, textID)
          ? clearStep(tx, textID, PAGE_RULES_VERSION)
          : "done",
      );
    }
    for (let from = 0; from < lines.length; from += STEP_PAGES) {
      yield;
      inOneWrite(db, (tx) => {
        if (!hasOldRules(tx, textID)) return;
        const rows: [pageID: number, text: string, seam: string][] = [];
        for (const [at, ownLines] of lines
          .slice(from, from + STEP_PAGES)
          .entries()) {
          const pageIndex = from + at;
          const unit = tx.get(
            writePage({
              textID,
              pageIndex,
              rules: PAGE_RULES_VERSION,
              tokenizer,
              ...labels[pageIndex]!,
              lines: JSON.stringify(ownLines),
            }),
          );
          if (unit === undefined) continue;
          const body = bodyAt(pageIndex);
          if (body === "") continue;
          const { text, seam } = indexedPage(
            { body, next: bodyAt(pageIndex + 1) },
            bodiesOverPageEnd(pageIndex),
          );
          rows.push([unit.pageID, text, seam]);
        }
        insertTexts(
          tx,
          PAGE_TEXTS,
          sql`select value ->> 0, value ->> 1, value ->> 2 from json_each(${JSON.stringify(rows)})`,
        );
      });
    }
    inOneWrite(db, (tx) =>
      tx.run(keepRules({ textID, rules: PAGE_RULES_VERSION })),
    );
    yield;
  }
}
