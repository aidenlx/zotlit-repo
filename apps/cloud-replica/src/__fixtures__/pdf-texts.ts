import type { PdfHolder } from "#interface.ts";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { printedRecord } from "@zotlit/db/__fixtures__/pdf-page";
import { encodeRecord, RECORD_VERSION } from "@zotlit/db/pdf-record";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

export const md5Of = (text: string) =>
  createHash("md5").update(text).digest("hex");

export const pdfsInZotero = (
  { api: { user, groups } }: WorkloadServer,
  count: number,
): PdfHolder[] =>
  [
    [user, count - 1] as const,
    [groups.values().next().value!, 1] as const,
  ].flatMap(([{ ref, items }, count]) =>
    [...items.values()]
      .filter(
        ({ data }) =>
          data.contentType === "application/pdf" &&
          data.linkMode !== "linked_url" &&
          data.deleted !== 1 &&
          typeof data.parentItem === "string" &&
          items.get(data.parentItem)?.data.deleted !== 1,
      )
      .slice(0, count)
      .map(({ data: { key, md5 } }) => ({
        library: ref,
        key,
        md5: typeof md5 === "string" ? md5 : md5Of(key),
      })),
  );

export function changeMd5InZotero(
  { api: { user, groups } }: WorkloadServer,
  { library: { type, id }, key }: PdfHolder,
  md5: string | null,
): void {
  const library = type === "user" ? user : groups.get(id)!;
  library.updateItem(key, { md5 });
}

export const base64 = (part: Uint8Array) => ({
  base64: Buffer.from(part).toString("base64"),
});

export const partsOf = (...pages: readonly string[]) =>
  encodeRecord(printedRecord(pages.map((words) => [words]))).map((part) =>
    deflateRawSync(part),
  );

export const upload = (
  syncId: string,
  { md5, ...attachment }: PdfHolder,
  change: object = {},
) => ({
  syncId,
  recordVersion: RECORD_VERSION,
  md5,
  pageCount: 2,
  textPages: 2,
  attachments: [attachment],
  parts: partsOf(md5, `${md5} again`).map(base64),
  ...change,
});
