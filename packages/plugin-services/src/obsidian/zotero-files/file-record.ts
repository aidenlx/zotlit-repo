import type { ZoteroFileProblem } from "#core/zotero-files/refusal.ts";
import { Effect } from "effect";

import { ZOTERO_FILE_SYNC_STATE } from "@zotlit/db";
import { parseAttachmentPath } from "@zotlit/db/path";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

/** What the Zotero database says about the file of an attachment. */
export interface ZoteroFileRecord {
  readonly whenAbsent: Extract<
    ZoteroFileProblem["reason"],
    "not-downloaded" | "missing"
  >;
  /** Zotero syncs the files of the library. Without it, the file on this computer is the current one. */
  readonly librarySyncsFiles: boolean;
  /** Zotero marked the file to download, and it syncs the files of the library. */
  readonly downloadPending: boolean;
  readonly syncedMd5: string | null;
  /** `null` when the database does not know it, or when Zotero syncs no files. */
  readonly serverMd5: string | null;
  readonly fileName: string | null;
}

export const UNRECORDED_ZOTERO_FILE: ZoteroFileRecord = {
  whenAbsent: "missing",
  librarySyncsFiles: true,
  downloadPending: false,
  syncedMd5: null,
  serverMd5: null,
  fileName: null,
};

/**
 * Zotero takes its mark off a file that the storage does not have, and it loses
 * the mark when its file sync history is reset. So the bytes decide where the
 * server names an md5: the old version of the file is never used, and a file
 * that was changed on this computer is, except when Zotero will replace it.
 *
 * `md5` is `null` when nothing made ZotLit read the bytes.
 */
export function fileProblem(
  record: ZoteroFileRecord,
  file: { readonly md5: string | null } | null,
  outdatedMd5?: string,
): ZoteroFileProblem | undefined {
  if (file === null) return { reason: record.whenAbsent };
  const { md5 } = file;
  if (md5 !== null && md5 === record.serverMd5) return undefined;
  const outdated =
    record.downloadPending ||
    (md5 !== null &&
      (isOldVersion(record, md5) ||
        (record.librarySyncsFiles && md5 === outdatedMd5)));
  return outdated ? { reason: "outdated" } : undefined;
}

export const isOldVersion = (
  { syncedMd5, serverMd5 }: ZoteroFileRecord,
  md5: string,
): boolean => serverMd5 !== null && md5 !== serverMd5 && md5 === syncedMd5;

export const zoteroFileRecords = Effect.fnUntraced(function* (
  reads: Pick<ZoteroReadsApi, "AttachmentSyncStates">,
  attachmentKeys: readonly string[],
) {
  const pref = yield* ZoteroPref;
  // Zotero writes only the values that differ from its defaults, and both default to on.
  const syncsFiles = {
    personal: (yield* pref.get("sync.storage.enabled")) !== false,
    group: (yield* pref.get("sync.storage.groups.enabled")) !== false,
  };
  const states = yield* reads.AttachmentSyncStates({ attachmentKeys });
  return new Map(
    Array.from(states, ([indexedKey, file]) => {
      const { key, syncState, linkMode, serverMd5 } = file;
      const toDownload =
        syncState === ZOTERO_FILE_SYNC_STATE.toDownload ||
        syncState === ZOTERO_FILE_SYNC_STATE.forceDownload;
      const libraryType =
        parseIndexedKey(indexedKey)?.groupID == null ? "personal" : "group";
      const synced = syncsFiles[libraryType];
      const path = parseAttachmentPath(file.path, linkMode, key);
      const record: ZoteroFileRecord = {
        whenAbsent: toDownload ? "not-downloaded" : "missing",
        librarySyncsFiles: synced,
        downloadPending: toDownload && synced,
        syncedMd5: file.syncedMd5,
        serverMd5: synced ? serverMd5 : null,
        fileName: path.kind === "storage" ? path.filename : null,
      };
      return [indexedKey, record] as const;
    }),
  );
});
