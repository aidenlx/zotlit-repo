import { inflateRawSync } from "node:zlib";

import type { ZoteroDatabase } from "@zotlit/db";
import { findPdfAttachments } from "@zotlit/db";
import {
  cloudPdfTexts,
  hasTextsOfOtherVersion,
  keepCloudPdfText,
  matchCloudPdfs,
  openCloudPdfHolders,
  openPdfTextStore,
  unheldCloudPdfs,
} from "@zotlit/db/pdf-text";
import type { ReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver.ts";

import { BUILD } from "./build.ts";
import type {
  PdfHolder,
  PdfTextCheckAnswer,
  PdfTextKeepAnswer,
  PdfTextUpload,
} from "./interface.ts";
import { PDF_TEXT_RULES } from "./interface.ts";
import { PDF_PART_BYTES, PDF_TEXT_BYTES } from "./limits.ts";

export const PDF_TEXT_FILE = "/pdf-text.sqlite";

const inflatePart = (part: Uint8Array): string =>
  inflateRawSync(part, { maxOutputLength: PDF_PART_BYTES }).toString("utf8");

export function refusalOfParts(
  parts: readonly Uint8Array[],
): PdfTextKeepAnswer | null {
  if (parts.reduce((sum, part) => sum + part.length, 0) > PDF_TEXT_BYTES)
    return { state: "too-large" };
  try {
    for (const part of parts) inflatePart(part);
    return null;
  } catch (error) {
    return Error.isError(error) &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE"
      ? { state: "too-large" }
      : { state: "invalid-request", reason: PDF_TEXT_RULES.parts };
  }
}

function openFile(driver: ReplicaDriver) {
  const file = driver.open(PDF_TEXT_FILE);
  // SQLite ignores a change from `auto_vacuum = none` after the file has a table.
  file.exec("pragma auto_vacuum = incremental");
  openPdfTextStore(file.db, BUILD.tokenizerVersion);
  openCloudPdfHolders(file.db);
  return file;
}

export function openPdfTextFile(driver: ReplicaDriver) {
  let file = openFile(driver);
  if (hasTextsOfOtherVersion(file.db)) {
    file.close();
    driver.remove(PDF_TEXT_FILE);
    file = openFile(driver);
  }
  const { db } = file;
  return {
    close: () => file.close(),
    counts: () => cloudPdfTexts(db, BUILD.tokenizerVersion),
    match: (library: ZoteroDatabase) =>
      matchCloudPdfs(db, (pdfs) => findPdfAttachments(library, pdfs)),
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
