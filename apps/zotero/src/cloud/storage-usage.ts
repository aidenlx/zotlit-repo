import type { FluentMessage } from "#lib/l10n.ts";
import { getLogger } from "@logtape/logtape";
import { Effect } from "effect";

import type { StorageUsageWords } from "@zotlit/shared/storage-usage";
import { storageUsageWords } from "@zotlit/shared/storage-usage";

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

export const readStorageUsage = Effect.fnUntraced(function* (
  port: Pick<ZoteroFileSyncPort, "readRecord" | "readPassword">,
) {
  const record = decodeRecord(port.readRecord());
  const password =
    record && (yield* Effect.promise(() => port.readPassword(record.username)));
  if (!record || !password) return { _tag: "Failed" } as const;
  return yield* requestStorageUsage(record.line, {
    username: record.username,
    password,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync((): StorageAnswer => {
        logger.warning("could not read the storage use", { error });
        return { _tag: "Failed" };
      }),
    ),
  );
});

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
