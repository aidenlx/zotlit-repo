import type { WebdavLogin } from "#kit/credential-store.ts";
import { Effect } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { storageOrigins } from "@zotlit/cloud-contract/lines";
import { failureFacts } from "@zotlit/shared/log-text";

import type { FileSyncRecord, ZoteroFileSync } from "./zotero-storage.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

import { CredentialStore } from "#kit/credential-store.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";

export type StorageAddress = Pick<ZoteroFileSync, "scheme" | "url">;

export type FileSyncState =
  | { readonly _tag: "AccountCheck"; readonly credentialName: string }
  | { readonly _tag: "Off" }
  | { readonly _tag: "OtherServer"; readonly server: string }
  | {
      readonly _tag: "InUse";
      readonly record: FileSyncRecord;
      readonly address: StorageAddress;
      readonly enabled: boolean;
    };

export function storageAddress(origin: string): StorageAddress {
  const { protocol, host, pathname } = new URL(origin);
  return {
    scheme: protocol === "http:" ? "http" : "https",
    url: `${host}${pathname.replace(/\/$/u, "")}`,
  };
}

export function addressText({ scheme, url }: StorageAddress): string {
  return `${scheme}://${url}`;
}

export function lineAddress(line: WorkerLine): StorageAddress {
  return storageAddress(storageOrigins[line]);
}

function isOurs(record: FileSyncRecord, current: ZoteroFileSync): boolean {
  const address = lineAddress(record.line);
  return (
    current.protocol === "webdav" &&
    current.scheme === address.scheme &&
    current.url === address.url &&
    current.username === record.username
  );
}

export function fileSyncState(
  record: FileSyncRecord | undefined,
  current: ZoteroFileSync,
): FileSyncState {
  if (record && isOurs(record, current)) {
    return {
      _tag: "InUse",
      record,
      address: lineAddress(record.line),
      enabled: current.enabled,
    };
  }
  if (current.enabled && current.protocol === "webdav" && current.url !== "") {
    return { _tag: "OtherServer", server: addressText(current) };
  }
  return { _tag: "Off" };
}

export const readFileSyncState = Effect.gen(function* () {
  const storage = yield* ZoteroStorage;
  const credentialName = yield* storage.nameToCheck;
  if (credentialName !== undefined)
    return { _tag: "AccountCheck", credentialName } satisfies FileSyncState;
  const record = yield* storage.record;
  const settings = yield* storage.settings;
  return fileSyncState(record, settings);
});

/** The password of `username` while Zotero's file sync uses it. */
export const readPassword = Effect.fnUntraced(function* (username: string) {
  const storage = yield* ZoteroStorage;
  const sync = yield* ZoteroSync;
  const settings = yield* storage.settings;
  return settings.username === username ? yield* sync.password : undefined;
});

const writeSettings = Effect.fnUntraced(function* (
  from: ZoteroFileSync,
  to: ZoteroFileSync,
) {
  const storage = yield* ZoteroStorage;
  const sync = yield* ZoteroSync;
  yield* storage.write({ ...to, verified: false });
  if (from.protocol !== to.protocol || from.url !== to.url)
    yield* sync.resetFileStates;
  yield* sync.dropController;
});

// A close of the pane interrupts its fibers. A half-made change would leave a
// login that no record names, so this one and the stop below run to their end.
export const useCloudFileSync = Effect.fnUntraced(function* (
  line: WorkerLine,
  login: WebdavLogin,
  credentialName: string,
) {
  const storage = yield* ZoteroStorage;
  const credentials = yield* CredentialStore;
  const earlier = yield* storage.record;
  const current = yield* storage.settings;
  const prior = earlier && isOurs(earlier, current) ? earlier.prior : current;
  const saved = yield* credentials.save(login).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logError("Zotero did not save the WebDAV password").pipe(
        Effect.annotateLogs({ failure: failureFacts(error) }),
        Effect.as(false),
      ),
    ),
  );
  if (!saved) return "password-not-saved";
  if (earlier && earlier.username !== login.username)
    yield* credentials.remove(earlier.username);
  yield* storage.saveRecord({
    line,
    credentialName,
    username: login.username,
    prior,
  });
  yield* writeSettings(current, {
    enabled: true,
    protocol: "webdav",
    ...lineAddress(line),
    username: login.username,
  });
  yield* Effect.logInfo("set Zotero file sync to ZotLit Cloud").pipe(
    Effect.annotateLogs({ line, from: current.protocol }),
  );
  return "in-use";
}, Effect.uninterruptible);

export const turnOnFileSync = Effect.gen(function* () {
  const storage = yield* ZoteroStorage;
  const current = yield* storage.settings;
  yield* writeSettings(current, { ...current, enabled: true });
}).pipe(Effect.uninterruptible);

export const stopCloudFileSync = Effect.gen(function* () {
  const storage = yield* ZoteroStorage;
  const credentials = yield* CredentialStore;
  const record = yield* storage.record;
  if (!record) return;
  const current = yield* storage.settings;
  if (isOurs(record, current)) {
    yield* writeSettings(current, record.prior);
    yield* Effect.logInfo("gave back the prior Zotero file sync settings").pipe(
      Effect.annotateLogs({ to: record.prior.protocol }),
    );
  }
  yield* credentials.remove(record.username);
  yield* storage.saveRecord(undefined);
}).pipe(Effect.uninterruptible);
