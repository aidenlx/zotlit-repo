import type { ZoteroFileProblem } from "#core/zotero-files/refusal.ts";
import { Effect } from "effect";

import type { Attachment } from "@zotlit/db";
import { ZOTERO_FILE_SYNC_STATE } from "@zotlit/db";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

export interface ZoteroFileRecord {
  readonly whenAbsent: Extract<
    ZoteroFileProblem["reason"],
    "not-downloaded" | "missing"
  >;
  readonly downloadPending: boolean;
}

export const UNRECORDED_ZOTERO_FILE: ZoteroFileRecord = {
  whenAbsent: "missing",
  downloadPending: false,
};

export function fileProblem(
  record: ZoteroFileRecord,
  present: boolean,
): ZoteroFileProblem | undefined {
  if (!present) return { reason: record.whenAbsent };
  return record.downloadPending ? { reason: "outdated" } : undefined;
}

export const zoteroFileRecords = Effect.fnUntraced(function* (
  reads: Pick<ZoteroReadsApi, "AttachmentSyncStates">,
  attachments: Iterable<
    Pick<Attachment, "libraryID" | "groupID" | "key" | "indexedKey">
  >,
) {
  const pref = yield* ZoteroPref;
  // Zotero writes only the values that differ from its defaults, and both default to on.
  const syncsFiles = {
    personal: (yield* pref.get("sync.storage.enabled")) !== false,
    group: (yield* pref.get("sync.storage.groups.enabled")) !== false,
  };
  const records = yield* Effect.forEach(
    Map.groupBy(attachments, ({ libraryID }) => libraryID),
    ([libraryID, ofLibrary]) =>
      reads
        .AttachmentSyncStates({
          libraryID,
          keys: ofLibrary.map(({ key }) => key),
        })
        .pipe(
          Effect.map((states) => {
            const stateOf = new Map(
              states.map(({ key, syncState }) => [key, syncState]),
            );
            return ofLibrary.map(({ key, indexedKey, groupID }) => {
              const state = stateOf.get(key);
              const toDownload =
                state === ZOTERO_FILE_SYNC_STATE.toDownload ||
                state === ZOTERO_FILE_SYNC_STATE.forceDownload;
              const record: ZoteroFileRecord = {
                whenAbsent: toDownload ? "not-downloaded" : "missing",
                downloadPending:
                  toDownload &&
                  (groupID === null ? syncsFiles.personal : syncsFiles.group),
              };
              return [indexedKey, record] as const;
            });
          }),
        ),
    { concurrency: "unbounded" },
  );
  return new Map(records.flat());
});
