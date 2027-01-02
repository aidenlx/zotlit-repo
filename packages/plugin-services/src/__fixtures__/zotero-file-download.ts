import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import { Effect, Layer } from "effect";

import { ZoteroFileDownload } from "#desktop/zotero-files/download.ts";

import { ZoteroDownloadCancelled } from "#core/zotero-files/refusal.ts";

/** What the Zotero database says after Zotero tried to download a file. Without it, Zotero does not answer. */
export type DownloadAnswer = (
  attachmentKey: string,
) => ZoteroFileRecord | "cancelled" | undefined;

export const layerZoteroDownloads = (
  recordAfter: DownloadAnswer = () => undefined,
) =>
  Layer.succeed(ZoteroFileDownload, {
    download: (toDownload) =>
      Effect.suspend(() => {
        const records = new Map<string, ZoteroFileRecord>();
        for (const key of toDownload) {
          const record = recordAfter(key);
          if (record === "cancelled")
            return Effect.fail(ZoteroDownloadCancelled.make({}));
          if (record) records.set(key, record);
        }
        return Effect.succeed(records);
      }),
  });
