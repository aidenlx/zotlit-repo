import type { FluentMessage } from "#lib/l10n.ts";
import { getLogger } from "@logtape/logtape";

import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";
import type { StorageUsageWords } from "@zotlit/shared/storage-usage";
import { storageUsageWords } from "@zotlit/shared/storage-usage";

import type { StorageHttp } from "./cloud-api.ts";
import { requestStorageUsage } from "./cloud-api.ts";
import type { ZoteroFileSyncPort } from "./file-sync.ts";
import { decodeRecord } from "./file-sync.ts";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

export type StorageUsage =
  | { readonly _tag: "Reading" }
  | {
      readonly _tag: "Open" | "Locked";
      readonly usedBytes: number;
      readonly quotaBytes: number;
    }
  | { readonly _tag: "NoPlan" }
  | { readonly _tag: "Failed" };

export type StorageAnswer = Exclude<StorageUsage, { readonly _tag: "Reading" }>;

export interface StorageRead {
  readonly fetch: StorageHttp["fetch"];
  readonly aborter: AbortController;
}

export async function readStorageUsage(
  port: Pick<ZoteroFileSyncPort, "readRecord" | "readPassword">,
  { fetch, aborter }: StorageRead,
): Promise<StorageAnswer> {
  const record = decodeRecord(port.readRecord());
  const password = record && (await port.readPassword(record.username));
  if (!record || !password) return { _tag: "Failed" };
  let late = false;
  const deadline = setTimeout(() => {
    late = true;
    aborter.abort();
  }, CLOUD_REQUEST_DEADLINE_MS);
  try {
    return await requestStorageUsage(
      { fetch, signal: aborter.signal },
      record.line,
      { username: record.username, password },
    );
  } catch (error) {
    if (late || !aborter.signal.aborted) {
      logger.warning("could not read the storage use", { error, late });
    }
    return { _tag: "Failed" };
  } finally {
    clearTimeout(deadline);
  }
}

export interface UsageView {
  readonly line: FluentMessage;
  readonly action: "files" | "plans";
  readonly note:
    | {
        readonly text: FluentMessage;
        readonly strong: boolean;
        readonly makeSpace: boolean;
      }
    | undefined;
}

const ONLY_LINE = {
  Reading: "zotlit-prefs-cloud-usage-reading",
  NoPlan: "zotlit-prefs-cloud-failed-plan",
  Failed: "zotlit-prefs-cloud-usage-failed",
} as const;

function roomNote({ room, left }: StorageUsageWords): UsageView["note"] {
  switch (room) {
    case "space":
      return undefined;
    case "near":
      return {
        text: { id: "zotlit-prefs-cloud-storage-near", args: { left } },
        strong: false,
        makeSpace: true,
      };
    case "full":
      return {
        text: { id: "zotlit-prefs-cloud-storage-full" },
        strong: true,
        makeSpace: true,
      };
  }
}

export function usageView(usage: StorageUsage): UsageView {
  if (!("usedBytes" in usage)) {
    return {
      line: { id: ONLY_LINE[usage._tag] },
      action: usage._tag === "NoPlan" ? "plans" : "files",
      note: undefined,
    };
  }
  const words = storageUsageWords(usage.usedBytes, usage.quotaBytes);
  return {
    line: {
      id: "zotlit-prefs-cloud-usage",
      args: { used: words.used, limit: words.limit },
    },
    action: "files",
    note:
      usage._tag === "Locked"
        ? {
            text: { id: "zotlit-prefs-cloud-storage-locked" },
            strong: false,
            makeSpace: false,
          }
        : roomNote(words),
  };
}
