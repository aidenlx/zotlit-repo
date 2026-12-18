import { sha256 } from "@noble/hashes/sha2.js";
import type { Effect } from "effect";
import { Option, Schema } from "effect";

import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

import { Md5 } from "./source.ts";
import type { StoreFailed } from "./store.ts";

/**
 * The attachment file store of a vault is one folder of the origin private
 * file system, `zotlit/<vault ID path>/files/`, beside the replica's pool.
 *
 * - `<md5>.verified-v1`: a complete, immutable download. The name records
 *   the checked digest. Only a rename from a flushed part creates this entry.
 * - `<md5>.head`: 16 bytes, the size of the file and the time it was last
 *   opened (ms since the epoch), rewritten at each open and at no page read.
 *   Eviction removes the files opened longest ago first.
 * - `<part>.part`: the bytes of one whole download while it runs, at their
 *   offsets, under a name that the store makes for it. No read of a file
 *   sees them until the rename. Startup removes abandoned parts.
 */
export const FILES_FOLDER = "files";

export const ZoteroKey = Schema.String.check(
  Schema.isPattern(/^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u),
).pipe(Schema.brand("ZoteroKey"));
export type ZoteroKey = typeof ZoteroKey.Type;

/**
 * The name of a whole download's own entry: the time its store started, in
 * ms since the epoch, and the count of downloads that the store began.
 */
export const PartId = Schema.String.check(Schema.isPattern(/^\d+-\d+$/u)).pipe(
  Schema.brand("PartId"),
);
export type PartId = typeof PartId.Type;

export type StoreEntry =
  | { readonly kind: "data"; readonly md5: Md5 }
  | { readonly kind: "legacy"; readonly md5: Md5; readonly name: string }
  | { readonly kind: "head"; readonly md5: Md5 }
  | { readonly kind: "inventory" }
  | { readonly kind: "pendingInventory" }
  | { readonly kind: "buffer" }
  | { readonly kind: "backup" }
  | { readonly kind: "part"; readonly id: PartId };

export interface FileHead {
  readonly size: number;
  readonly openedAt: number;
}

const Owner = Schema.Struct({
  md5: Md5,
  itemKey: ZoteroKey,
  name: Schema.String,
  newerInPart: Schema.NullOr(Md5),
});
export type OwnerRecord = typeof Owner.Type;

export const HEAD_BYTES = 16;

/**
 * The subset of `FileSystemSyncAccessHandle` that the store uses. Each call
 * is synchronous and throws as the handle does.
 */
export interface StoreFile {
  getSize(): number;
  read(buffer: Uint8Array, options: { readonly at: number }): number;
  write(buffer: Uint8Array, options: { readonly at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

export type EntryFile = Pick<Blob, "size" | "arrayBuffer">;

export interface ListedEntry {
  readonly name: string;
  /**
   * Takes no access handle, so a handle that the store holds on the entry
   * does not refuse it.
   */
  readonly file: Effect.Effect<EntryFile, StoreFailed>;
}

export interface StoreFolder {
  readonly names: Effect.Effect<readonly string[], StoreFailed>;
  readonly entries: Effect.Effect<readonly ListedEntry[], StoreFailed>;
  open(
    name: string,
    mode: "existing" | "create",
  ): Effect.Effect<Option.Option<StoreFile>, StoreFailed>;
  /** Removing a name that is absent succeeds. */
  remove(name: string): Effect.Effect<void, StoreFailed>;
  /** OPFS can replace an existing file if both files are closed. */
  move(from: string, to: string): Effect.Effect<void, StoreFailed>;
}

export function storeFolderPath(vaultId: string): readonly string[] {
  const parts = vaultId.split("/").filter((part) => part !== "");
  if (parts.length === 0 || parts.some((part) => part === "." || part === ".."))
    throw new Error(
      `No store folder for the vault ID ${JSON.stringify(vaultId)}`,
    );
  return ["zotlit", ...parts, FILES_FOLDER];
}

const VERIFIED_FILE_VERSION = 1;
const SUFFIX = {
  data: `.verified-v${VERIFIED_FILE_VERSION}`,
  head: ".head",
} as const;

export function entryName(entry: StoreEntry): string {
  switch (entry.kind) {
    case "data":
    case "head":
      return entry.md5 + SUFFIX[entry.kind];
    case "legacy":
      return entry.name;
    case "inventory":
      return "owners";
    case "buffer":
    case "backup":
      return entry.kind;
    case "pendingInventory":
      return "owners.tmp";
    case "part":
      return `${entry.id}.part`;
  }
}

const isMd5 = Schema.is(Md5);
const isPartId = Schema.is(PartId);

export function parseEntryName(name: string): StoreEntry | null {
  if (name === "buffer" || name === "backup") return { kind: name };
  if (name === "owners") return { kind: "inventory" };
  if (name === "owners.tmp") return { kind: "pendingInventory" };
  const dot = name.indexOf(".");
  const stem = dot === -1 ? name : name.slice(0, dot);
  const suffix = dot === -1 ? "" : name.slice(dot);
  if (isMd5(stem)) {
    if (suffix === SUFFIX.data) return { kind: "data", md5: stem };
    if (suffix === "" || suffix === ".ranges" || suffix === ".bad")
      return { kind: "legacy", md5: stem, name };
    if (suffix === SUFFIX.head) return { kind: "head", md5: stem };
    return null;
  }
  if (isPartId(stem))
    return suffix === ".part" ? { kind: "part", id: stem } : null;
  return null;
}

const float64s = (values: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setFloat64(index * 8, value, true));
  return bytes;
};

const isOffset = (value: number) => Number.isSafeInteger(value) && value >= 0;

export function encodeHead(head: FileHead): Uint8Array {
  return float64s([head.size, head.openedAt]);
}

export function decodeHead(bytes: Uint8Array): FileHead | null {
  if (bytes.byteLength !== HEAD_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getFloat64(0, true);
  const openedAt = view.getFloat64(8, true);
  return isOffset(size) && Number.isFinite(openedAt)
    ? { size, openedAt }
    : null;
}

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });
const reservedRemovalMd5 = "--------------------------------";
const decodeOwners = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      verifiedFiles: Schema.optionalKey(Schema.Literal(true)),
      removing: Schema.Union([Md5, Schema.Literal(reservedRemovalMd5)]),
      owners: Schema.Array(Schema.Tuple([ZoteroKey, Owner])),
      kept: Schema.Array(Schema.String.check(Schema.isPattern(INDEXED_KEY_RE))),
    }),
  ),
);

const RECORD_VERSION = 1;

const HEADER_BYTES = 5;

function encodeFramedJson(value: unknown, minimum: number): Uint8Array {
  const body = encoder.encode(JSON.stringify(value));
  const bytes = new Uint8Array(Math.max(minimum, HEADER_BYTES + body.length));
  bytes[0] = RECORD_VERSION;
  new DataView(bytes.buffer).setUint32(1, bytes.length - HEADER_BYTES);
  bytes.fill(0x20, HEADER_BYTES + body.length);
  bytes.set(body, HEADER_BYTES);
  return bytes;
}

function decodeFramedJsonText(bytes: Uint8Array): string | null {
  if (bytes.length < HEADER_BYTES) return null;
  if (bytes[0] !== RECORD_VERSION && bytes[0] !== 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint32(1) !== bytes.length - HEADER_BYTES) return null;
  try {
    return utf8.decode(bytes.subarray(HEADER_BYTES));
  } catch {
    return null;
  }
}

export interface Inventory {
  readonly removing: Md5 | null;
  readonly owners: ReadonlyMap<ZoteroKey, OwnerRecord>;
  readonly kept: ReadonlySet<string>;
}

export function encodeInventory(
  { owners, kept, removing }: Inventory,
  capacity = 0,
) {
  const records = encodeFramedJson(
    {
      verifiedFiles: true,
      owners: [...owners],
      kept: [...kept],
      removing: removing ?? reservedRemovalMd5,
    },
    capacity - sha256.outputLen,
  );
  const bytes = new Uint8Array(sha256.outputLen + records.length);
  bytes.set(sha256(records));
  bytes.set(records, sha256.outputLen);
  return bytes;
}

export function decodeInventory(
  bytes: Uint8Array,
): Inventory | Pick<Inventory, "kept"> | null {
  const records = bytes.subarray(sha256.outputLen);
  if (!sha256(records).every((byte, i) => byte === bytes[i])) return null;
  const text = decodeFramedJsonText(records);
  if (text === null) return null;
  const rows = Option.getOrNull(decodeOwners(text));
  if (rows === null) return null;
  const owners = new Map(rows.owners);
  const kept = new Set(rows.kept);
  if (owners.size !== rows.owners.length || kept.size !== rows.kept.length)
    return null;
  if (records[0] !== RECORD_VERSION || !rows.verifiedFiles) return { kept };
  return {
    owners,
    kept,
    removing: rows.removing === reservedRemovalMd5 ? null : rows.removing,
  };
}
