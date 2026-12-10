import type { Redacted } from "effect";
import { Schema } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

// Zotero's file sync settings of My Library (prefs extensions.zotero.sync.storage.*).
// The password lives in the login manager, not here.
export const ZoteroFileSync = Schema.Struct({
  enabled: Schema.Boolean,
  protocol: Schema.Literals(["zotero", "webdav"]),
  scheme: Schema.Literals(["http", "https"]),
  // host[:port][/path], as Zotero stores it: no scheme, no trailing /zotero.
  url: Schema.String,
  username: Schema.String,
});
export type ZoteroFileSync = typeof ZoteroFileSync.Type;

export type StorageAddress = Pick<ZoteroFileSync, "scheme" | "url">;

// What the add-on set and the settings it replaced. It holds no secret.
export const FileSyncRecord = Schema.Struct({
  line: Schema.Literals(["production", "beta", "development"]),
  username: Schema.String,
  prior: ZoteroFileSync,
});
export type FileSyncRecord = typeof FileSyncRecord.Type;

export interface WebdavLogin {
  readonly username: string;
  readonly password: Redacted.Redacted<string>;
}

export type FileSyncState =
  | { readonly _tag: "Off" }
  | { readonly _tag: "OtherServer"; readonly server: string }
  | {
      readonly _tag: "InUse";
      readonly record: FileSyncRecord;
      readonly address: StorageAddress;
    };

export type FileSyncPatch = Partial<ZoteroFileSync> & {
  readonly verified?: false;
};

export interface ZoteroFileSyncPort {
  read(): ZoteroFileSync;
  write(patch: FileSyncPatch): void;
  readRecord(): string;
  saveRecord(json: string): void;
  addLogin(login: WebdavLogin): Promise<void>;
  removeLogin(username: string): Promise<void>;
  readPassword(
    username: string,
  ): Promise<Redacted.Redacted<string> | undefined>;
  resetSyncStates(): Promise<void>;
  dropController(): void;
  verify(window: Window): Promise<boolean>;
}

export declare function storageAddress(origin: string): StorageAddress;

export declare function fileSyncState(
  record: FileSyncRecord | undefined,
  current: ZoteroFileSync,
): FileSyncState;

export declare function readFileSyncState(
  port: ZoteroFileSyncPort,
): FileSyncState;

export declare function useCloudFileSync(
  port: ZoteroFileSyncPort,
  line: WorkerLine,
  login: WebdavLogin,
): Promise<FileSyncRecord>;

export declare function stopCloudFileSync(
  port: ZoteroFileSyncPort,
): Promise<void>;
