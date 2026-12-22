import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import { PAGE_INDEX_DDL, PDF_TEXT_DDL } from "./ddl.ts";
import { pageLabels } from "./page-label.ts";
import {
  furnitureOf,
  PAGE_RULES_VERSION,
  pageBody,
  withNextPage,
} from "./page-text.ts";
import { decodePages, PDF_TEXT_VERSION } from "./record.ts";
import { clearPageIndex } from "./sql/clearPageIndex.sql";
import { clearPages } from "./sql/clearPages.sql";
import { clearParts } from "./sql/clearParts.sql";
import { expireRules } from "./sql/expireRules.sql";
import { expireUnusedText } from "./sql/expireUnusedText.sql";
import { filesOf } from "./sql/filesOf.sql";
import { forgetFiles } from "./sql/forgetFiles.sql";
import { forgetText } from "./sql/forgetText.sql";
import { indexPage } from "./sql/indexPage.sql";
import { keepRules } from "./sql/keepRules.sql";
import { partsOf } from "./sql/partsOf.sql";
import { pdfTextMeta } from "./sql/pdfTextMeta.sql";
import { rulesOf } from "./sql/rulesOf.sql";
import { storeTables } from "./sql/storeTables.sql";
import { textByHash } from "./sql/textByHash.sql";
import { textWithOldRules } from "./sql/textWithOldRules.sql";
import { unusedTexts } from "./sql/unusedTexts.sql";
import { writeFile } from "./sql/writeFile.sql";
import { writePage } from "./sql/writePage.sql";
import { writePart } from "./sql/writePart.sql";
import { writePdfTextMeta } from "./sql/writePdfTextMeta.sql";
import { writeText } from "./sql/writeText.sql";

/** A PDF attachment of the Zotero database at the path `source`. */
export interface PdfAttachment {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
}

/** What tells that a file is the one that the store read, without a read of its bytes. */
export interface FileStamp {
  readonly size: number;
  /** The time of the last change, in whole milliseconds. */
  readonly modified: number;
}

export interface PdfFile extends PdfAttachment, FileStamp {
  readonly source: string;
  readonly md5: string;
}

/** The text of the file of an attachment, as the store has it. */
export interface HeldText extends FileStamp {
  /** False for a file with no text layer, and for a file that the Reader cannot open. */
  readonly searchable: boolean;
}

/** The record of a PDF, with each part compressed. No part: the Reader cannot open the file. */
export interface StoredRecord {
  readonly parts: readonly Uint8Array[];
  readonly pageCount: number;
  readonly textPages: number;
}

const inOneWrite = <A>(
  db: ZoteroWriteDatabase,
  write: (tx: ZoteroWriteDatabase) => A,
): A => db.transaction(write, { immediate: true });

/** Makes the tables of a new store, and a new page index when the tokenizer is newer. */
export function openPdfTextStore(
  db: ZoteroWriteDatabase,
  tokenizer: number,
): void {
  inOneWrite(db, (tx) => {
    if (tx.get(storeTables())!.count === 0)
      for (const statement of PDF_TEXT_DDL) tx.run(statement);
    const held = tx.get(pdfTextMeta({ key: "tokenizer" }))?.value ?? 0;
    if (held >= tokenizer) return;
    for (const table of ["pageIndex", "pageUnit"])
      tx.run(sql`drop table if exists ${sql.identifier(table)}`);
    for (const statement of PAGE_INDEX_DDL) tx.run(statement);
    tx.run(expireRules());
    tx.run(writePdfTextMeta({ key: "tokenizer", value: tokenizer }));
  });
}

/** Forgets the files of attachments that the source no longer has (`settleTexts` then forgets their texts), and gives the text that the store has for each attachment: null for one that it must read. */
export function followAttachments(
  db: ZoteroWriteDatabase,
  source: string,
  attachments: readonly PdfAttachment[],
): (HeldText | null)[] {
  return inOneWrite(db, (tx) => {
    const files = new Map(
      tx.all(filesOf({ source })).map((file) => [file.itemID, file]),
    );
    const held = attachments.map(({ itemID, libraryID, key }) => {
      const file = files.get(itemID);
      if (file?.key !== key || file.libraryID !== libraryID) return null;
      files.delete(itemID);
      return file.version === PDF_TEXT_VERSION
        ? {
            size: file.size,
            modified: file.modified,
            searchable: file.textPages > 0,
          }
        : null;
    });
    if (files.size > 0)
      tx.run(
        forgetFiles({ source, itemIDs: JSON.stringify([...files.keys()]) }),
      );
    return held;
  });
}

function keepFile(db: ZoteroDatabase, file: PdfFile, textID: number): void {
  db.run(writeFile({ ...file, textID }));
}

/** Gives a file the record that the store has for its bytes. Null: the store has no such record. */
export function keepKnownFile(
  db: ZoteroWriteDatabase,
  file: PdfFile,
): HeldText | null {
  return inOneWrite(db, (tx) => {
    const text = tx.get(textByHash({ md5: file.md5 }));
    if (text?.version !== PDF_TEXT_VERSION) return null;
    keepFile(tx, file, text.textID);
    return {
      size: file.size,
      modified: file.modified,
      searchable: text.textPages > 0,
    };
  });
}

/** Writes the record of a file. A record of the same bytes that another window wrote first stays. */
export function keepPdfText(
  db: ZoteroWriteDatabase,
  file: PdfFile,
  { parts, pageCount, textPages }: StoredRecord,
): void {
  inOneWrite(db, (tx) => {
    const known = tx.get(textByHash({ md5: file.md5 }));
    if (known?.version === PDF_TEXT_VERSION)
      return keepFile(tx, file, known.textID);
    const { textID } = tx.get(
      writeText({
        md5: file.md5,
        version: PDF_TEXT_VERSION,
        pageCount,
        textPages,
      }),
    )!;
    tx.run(clearParts({ textID }));
    for (const [part, data] of parts.entries())
      tx.run(writePart({ textID, part, data }));
    keepFile(tx, file, textID);
  });
}

/** The pages that one step writes into the index or takes out of it, so that a search does not wait for a whole book. */
const STEP_PAGES = 100;

const hasOldRules = (db: ZoteroDatabase, textID: number): boolean =>
  (db.get(rulesOf({ textID }))?.rules ?? PAGE_RULES_VERSION) <
  PAGE_RULES_VERSION;

/** Takes some pages of a text with rules older than `below` out of the index. False: more of them can be there. */
function clearStep(db: ZoteroDatabase, textID: number, below: number): boolean {
  const pages = db.all(clearPages({ textID, below, limit: STEP_PAGES }));
  db.run(
    clearPageIndex({
      pageIDs: JSON.stringify(pages.map(({ pageID }) => pageID)),
    }),
  );
  return pages.length < STEP_PAGES;
}

/** Forgets each text that no file has. A text that gets a file during this work stays, with old rules. */
function* forgetUnused(db: ZoteroWriteDatabase): Generator<void, void> {
  for (const { textID } of db.all(unusedTexts())) {
    for (let done = false; !done;) {
      yield;
      done = inOneWrite(db, (tx) => {
        if (tx.get(expireUnusedText({ textID })) === undefined) return true;
        if (!clearStep(tx, textID, PAGE_RULES_VERSION + 1)) return false;
        tx.run(clearParts({ textID }));
        tx.run(forgetText({ textID }));
        return true;
      });
    }
  }
}

/**
 * Forgets the texts that no file has, then indexes the texts that have no page
 * in the index, or pages of older rules. Each step is one transaction. A stop
 * leaves its text marked, and the next run goes on with it. Another window can
 * index the same text at the same time: a page that it wrote stays.
 */
export function* settleTexts(
  db: ZoteroWriteDatabase,
  inflate: (data: Uint8Array) => string,
): Generator<void, void> {
  yield* forgetUnused(db);
  for (;;) {
    const next = db.get(textWithOldRules({ rules: PAGE_RULES_VERSION }));
    if (next === undefined) return;
    const { textID } = next;
    const pages = decodePages(
      db.all(partsOf({ textID })).map(({ data }) => inflate(data)),
    );
    const furniture = furnitureOf(pages);
    const labels = pageLabels(pages);
    const bodies = pages.map((page, at) => pageBody(page, furniture[at]!));
    for (let done = false; !done;) {
      yield;
      done = inOneWrite(
        db,
        (tx) =>
          !hasOldRules(tx, textID) || clearStep(tx, textID, PAGE_RULES_VERSION),
      );
    }
    for (let from = 0; from < pages.length; from += STEP_PAGES) {
      yield;
      inOneWrite(db, (tx) => {
        if (!hasOldRules(tx, textID)) return;
        for (const [at, body] of bodies
          .slice(from, from + STEP_PAGES)
          .entries()) {
          const pageIndex = from + at;
          const unit = tx.get(
            writePage({
              textID,
              pageIndex,
              rules: PAGE_RULES_VERSION,
              ...labels[pageIndex]!,
              furniture: JSON.stringify(furniture[pageIndex]),
            }),
          );
          if (unit !== undefined && body !== "")
            tx.run(
              indexPage({
                pageID: unit.pageID,
                text: withNextPage(body, bodies[pageIndex + 1] ?? "").text,
              }),
            );
        }
      });
    }
    inOneWrite(db, (tx) =>
      tx.run(keepRules({ textID, rules: PAGE_RULES_VERSION })),
    );
    yield;
  }
}
