import { Effect } from "effect";

import { CompanionCloud } from "./cloud-api.ts";
import { readPassword } from "./file-sync.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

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

export const readStorageUsage = Effect.gen(function* () {
  const storage = yield* ZoteroStorage;
  const cloud = yield* CompanionCloud;
  const record = yield* storage.record;
  const password = record && (yield* readPassword(record.username));
  if (!record || !password) return { _tag: "Failed" } satisfies StorageAnswer;
  return yield* cloud.storageUsage(record.line, {
    username: record.username,
    password,
  });
});
