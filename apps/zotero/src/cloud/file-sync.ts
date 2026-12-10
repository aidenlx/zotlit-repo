import { getLogger } from "@logtape/logtape";
import type { Redacted } from "effect";
import { Option, Schema } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { storageOrigins } from "@zotlit/cloud-contract/lines";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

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

const decodeRecordJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FileSyncRecord),
);

export function decodeRecord(json: string): FileSyncRecord | undefined {
  return json === ""
    ? undefined
    : Option.getOrUndefined(decodeRecordJson(json));
}

export function encodeRecord(record: FileSyncRecord): string {
  return JSON.stringify(record);
}

// `enabled` is left out: a researcher who pauses file sync in Zotero still
// uses ZotLit Cloud as the server, and keeps its password.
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
    return { _tag: "InUse", record, address: lineAddress(record.line) };
  }
  if (current.enabled && current.protocol === "webdav" && current.url !== "") {
    return { _tag: "OtherServer", server: addressText(current) };
  }
  return { _tag: "Off" };
}

export async function readFileSyncState(
  port: ZoteroFileSyncPort,
): Promise<FileSyncState> {
  const record = decodeRecord(port.readRecord());
  const state = fileSyncState(record, port.read());
  if (record && state._tag !== "InUse") {
    await forget(port, record);
    logger.info("dropped the file sync record: the settings changed since");
  }
  return state;
}

async function forget(
  port: ZoteroFileSyncPort,
  record: FileSyncRecord,
): Promise<void> {
  await port.removeLogin(record.username);
  port.saveRecord("");
}

function serverChanged(from: ZoteroFileSync, to: ZoteroFileSync): boolean {
  return from.protocol !== to.protocol || from.url !== to.url;
}

export async function useCloudFileSync(
  port: ZoteroFileSyncPort,
  line: WorkerLine,
  login: WebdavLogin,
): Promise<FileSyncRecord> {
  const state = await readFileSyncState(port);
  const current = port.read();
  const prior = state._tag === "InUse" ? state.record.prior : current;
  if (state._tag === "InUse") await port.removeLogin(state.record.username);
  const record: FileSyncRecord = { line, username: login.username, prior };
  const next: ZoteroFileSync = {
    enabled: true,
    protocol: "webdav",
    ...lineAddress(line),
    username: login.username,
  };
  port.saveRecord(encodeRecord(record));
  await port.addLogin(login);
  port.write({ ...next, verified: false });
  if (serverChanged(current, next)) await port.resetSyncStates();
  port.dropController();
  logger.info("set Zotero file sync to ZotLit Cloud", {
    line,
    from: current.protocol,
  });
  return record;
}

export async function stopCloudFileSync(
  port: ZoteroFileSyncPort,
): Promise<void> {
  const record = decodeRecord(port.readRecord());
  if (!record) return;
  const current = port.read();
  if (isOurs(record, current)) {
    port.write({ ...record.prior, verified: false });
    if (serverChanged(current, record.prior)) await port.resetSyncStates();
    port.dropController();
    logger.info("gave back the prior Zotero file sync settings", {
      to: record.prior.protocol,
    });
  }
  await forget(port, record);
}
