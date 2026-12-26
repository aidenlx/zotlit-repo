import { inflateRawSync } from "node:zlib";

import type { ZoteroDatabase } from "@zotlit/db";
import { findPdfAttachments } from "@zotlit/db";
import { decodePages, decodeRecord } from "@zotlit/db/pdf-record";
import {
  cloudPdfTexts,
  hasTextsOfOtherVersion,
  keepCloudPdfText,
  matchCloudPdfs,
  matchedLibraryGeneration,
  openCloudPdfHolders,
  openPdfTextStore,
  pdfCounter,
  settleTexts,
  unheldCloudPdfs,
} from "@zotlit/db/pdf-text";
import type { ReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver.ts";
import { readGeneration } from "@zotlit/zotero-reads/worker/replica-store.ts";

import { BUILD } from "./build.ts";
import type {
  PdfHolder,
  PdfTextCheckAnswer,
  PdfTextKeepAnswer,
  PdfTextUpload,
} from "./interface.ts";
import { PDF_TEXT_RULES } from "./interface.ts";
import { MAX_INDEXED_PAGES, PDF_PART_BYTES, PDF_TEXT_BYTES } from "./limits.ts";

export const PDF_TEXT_FILE = "/pdf-text.sqlite";

export const inflatePart = (part: Uint8Array): string =>
  inflateRawSync(part, { maxOutputLength: PDF_PART_BYTES }).toString("utf8");

export function refusalOfParts(
  parts: readonly Uint8Array[],
): PdfTextKeepAnswer | null {
  if (parts.reduce((sum, part) => sum + part.length, 0) > PDF_TEXT_BYTES)
    return { state: "too-large" };
  try {
    let pages = 0;
    for (const [at, part] of parts.entries())
      if (at === 0) decodeRecord([inflatePart(part)]);
      else {
        pages += decodePages(inflatePart(part)).length;
        if (pages > MAX_INDEXED_PAGES) return { state: "too-large" };
      }
    return null;
  } catch (error) {
    return Error.isError(error) &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE"
      ? { state: "too-large" }
      : { state: "invalid-request", reason: PDF_TEXT_RULES.parts };
  }
}

export function openPdfTextFile(driver: ReplicaDriver) {
  const file = driver.open(PDF_TEXT_FILE);
  // SQLite ignores a change from `auto_vacuum = none` after the file has a table.
  file.exec("pragma auto_vacuum = incremental");
  openPdfTextStore(file.db, BUILD.tokenizerVersion);
  openCloudPdfHolders(file.db);
  const { db } = file;
  return {
    close: () => file.close(),
    hasOtherVersion: () => hasTextsOfOtherVersion(db),
    counts: () => cloudPdfTexts(db, BUILD.tokenizerVersion),
    held: { db, counts: pdfCounter(db, BUILD.tokenizerVersion) },
    match: (library: ZoteroDatabase) =>
      matchCloudPdfs(db, {
        generation: readGeneration(library),
        find: (pdfs) => findPdfAttachments(library, pdfs),
      }),
    isMatchedTo: (library: ZoteroDatabase) =>
      matchedLibraryGeneration(db) === readGeneration(library),
    index: () =>
      settleTexts(db, {
        tokenizer: BUILD.tokenizerVersion,
        inflate: inflatePart,
      }),
    check(
      library: ZoteroDatabase,
      holders: readonly PdfHolder[],
    ): PdfTextCheckAnswer {
      const unheld = unheldCloudPdfs(db, holders);
      const found = findPdfAttachments(library, unheld);
      return {
        state: "checked",
        missing: unheld.filter((_holder, at) => found[at] !== null),
        notInCopy: unheld.filter((_holder, at) => found[at] === null),
      };
    },
    *keep(
      library: ZoteroDatabase,
      { md5, attachments, ...record }: PdfTextUpload,
    ): Generator<void, PdfTextKeepAnswer> {
      const found = findPdfAttachments(library, attachments);
      const kept = attachments.flatMap((pdf, at) => {
        const inCopy = found[at];
        return inCopy ? [{ ...pdf, found: inCopy }] : [];
      });
      if (kept.length === 0) return { state: "not-in-copy" };
      yield* keepCloudPdfText(db, { md5, attachments: kept }, record);
      return { state: "kept" };
    },
  };
}

export type PdfTextFile = ReturnType<typeof openPdfTextFile>;
