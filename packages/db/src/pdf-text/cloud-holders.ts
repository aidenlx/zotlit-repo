import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import type { PdfInZotero } from "#queries/pdfs.ts";

import { sql } from "@zotlit/sqlite";

import { CLOUD_HOLDER_DDL } from "./ddl.ts";
import { PAGE_RULES_VERSION } from "./page-text.ts";
import { cloudHolders } from "./sql/cloudHolders.sql";
import { cloudTexts } from "./sql/cloudTexts.sql";
import { forgetHolders } from "./sql/forgetHolders.sql";
import { forgetOtherFiles } from "./sql/forgetOtherFiles.sql";
import { heldPdfs } from "./sql/heldPdfs.sql";
import { keepHolders } from "./sql/keepHolders.sql";
import { pdfTextMeta } from "./sql/pdfTextMeta.sql";
import { textVersion } from "./sql/textVersion.sql";
import { writeFiles } from "./sql/writeFiles.sql";
import { writePdfTextMeta } from "./sql/writePdfTextMeta.sql";
import type { PdfAttachment, StoredRecord } from "./store.ts";
import { forgetUnused, inOneWrite, keepPdfText } from "./store.ts";

import { RECORD_VERSION } from "#pdf-record/index.ts";

export const CLOUD_SOURCE = "cloud";
const MATCHED_GENERATION = "matchedGeneration";

type CloudPdf = PdfInZotero;

interface CloudPdfHolder extends CloudPdf {
  readonly md5: string;
}

interface CloudPdfTexts {
  readonly texts: number;
  readonly unindexed: number;
  readonly bytes: number;
}

export const openCloudPdfHolders = (db: ZoteroDatabase): void => {
  db.run(CLOUD_HOLDER_DDL);
};

export const hasTextsOfOtherVersion = (db: ZoteroDatabase): boolean =>
  (db.get(textVersion())?.version ?? RECORD_VERSION) !== RECORD_VERSION;

export function cloudPdfTexts(
  db: ZoteroDatabase,
  tokenizer: number,
): CloudPdfTexts {
  const { bytes } = db.get<{ bytes: number }>(
    sql`select (page_count - freelist_count) * page_size as bytes
      from pragma_page_count, pragma_freelist_count, pragma_page_size`,
  )!;
  return {
    ...db.get(cloudTexts({ rules: PAGE_RULES_VERSION, tokenizer }))!,
    bytes,
  };
}

export function unheldCloudPdfs(
  db: ZoteroDatabase,
  holders: readonly CloudPdfHolder[],
): CloudPdfHolder[] {
  const held = new Set(
    db
      .all(heldPdfs({ holders: JSON.stringify(holders) }))
      .map(({ position }) => position),
  );
  return holders.filter((_holder, at) => !held.has(at));
}

export function* keepCloudPdfText(
  db: ZoteroWriteDatabase,
  {
    md5,
    attachments,
  }: {
    readonly md5: string;
    readonly attachments: readonly (CloudPdf & {
      readonly found: PdfAttachment;
    })[];
  },
  record: StoredRecord,
): Generator<void, void> {
  inOneWrite(db, (tx) => {
    for (const { found } of attachments)
      keepPdfText(
        tx,
        { ...found, md5, sourceID: CLOUD_SOURCE, size: 0, modifiedMs: 0 },
        record,
      );
    tx.run(keepHolders({ md5, pdfs: JSON.stringify(attachments) }));
  });
  yield* forgetUnused(db);
}

/** The generation of the library file whose item IDs `pdfFile` holds. */
export const matchedGeneration = (db: ZoteroDatabase): number | undefined =>
  db.get(pdfTextMeta({ key: MATCHED_GENERATION }))?.value;

export function* matchCloudPdfs(
  db: ZoteroWriteDatabase,
  {
    generation,
    find,
  }: {
    readonly generation: number;
    readonly find: (
      pdfs: readonly CloudPdf[],
    ) => readonly (PdfAttachment | null)[];
  },
): Generator<void, void> {
  inOneWrite(db, (tx) => {
    const holders = tx
      .all(cloudHolders())
      .map(({ libraryType: type, libraryID: id, key, md5 }) => ({
        library: { type, id },
        key,
        md5,
      }));
    const found = find(holders);
    const gone = holders.filter((_holder, at) => found[at] === null);
    const files = JSON.stringify(
      holders.flatMap(({ md5 }, at) => {
        const pdf = found[at];
        return pdf ? [{ ...pdf, md5 }] : [];
      }),
    );
    tx.run(forgetHolders({ pdfs: JSON.stringify(gone) }));
    tx.run(forgetOtherFiles({ sourceID: CLOUD_SOURCE, files }));
    tx.run(writeFiles({ sourceID: CLOUD_SOURCE, files }));
    tx.run(writePdfTextMeta({ key: MATCHED_GENERATION, value: generation }));
  });
  yield* forgetUnused(db);
}
