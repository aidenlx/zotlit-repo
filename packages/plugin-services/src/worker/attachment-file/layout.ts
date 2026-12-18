import { sha256 } from "@noble/hashes/sha2.js";
import type { Effect } from "effect";
import { Option, Schema } from "effect";

import { Md5 } from "./source.ts";
import type { ByteRange, StoreFailed } from "./store.ts";

/**
 * The attachment file store of a vault is one folder of the origin private
 * file system, `zotlit/<vault ID path>/files/`, beside the replica's pool.
 * It holds these entries:
 *
 * - `<md5>`: the file's bytes at their own offsets. A range that was never
 *   written is a hole, so the file is only as long as its last written byte.
 * - `<md5>.ranges`: the presence log, one 16-byte record (start, end as
 *   little-endian float64) appended after each write of a range.
 * - `<md5>.head`: 16 bytes, the size of the file and the time it was last
 *   opened (ms since the epoch), rewritten at each open and at no page read.
 *   Eviction removes the files opened longest ago first.
 * - `<attachmentKey>.owner`: a cache of one owner. The store writes
 *   `owner.tmp` and moves it over the record only after the write completes.
 * - `owners`: the last committed set of attachment keys and their records.
 *   The store flushes `owners.tmp` before moving it over `owners`.
 * - `<part>.part`: the bytes of one whole download while it runs, at their
 *   offsets, under a name that the store makes for it. No read of a file
 *   sees them: the commit of the download moves the entry to `<md5>` once
 *   its md5 is checked, and every other end of the download removes it, as
 *   the next start of the store removes one that a crash left.
 *
 * A half-written state reads as less, never as wrong bytes. A write lands its
 * bytes before its range record, so a lost or torn record leaves the range
 * missing. A torn tail of the log is ignored, and a range counts only up to
 * the length of `<md5>`, so a store that the system cleared reads as empty.
 * A torn head reads as absent. A torn owner, a missing owner or a change
 * that did not reach both copies stops automatic removal.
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
  | { readonly kind: "ranges"; readonly md5: Md5 }
  | { readonly kind: "head"; readonly md5: Md5 }
  | { readonly kind: "owner"; readonly attachmentKey: ZoteroKey }
  | { readonly kind: "inventory" }
  | { readonly kind: "pendingInventory" }
  | { readonly kind: "pendingOwner" }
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
  legacy: Schema.optionalKey(Schema.Literal(true)),
});
export type OwnerRecord = typeof Owner.Type;

export const RANGE_RECORD_BYTES = 16;
export const HEAD_BYTES = 16;
const OWNER_KEYS_BYTES = 40;
const NEWLINE = 0x0a;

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
  /** Gives the closed entry `from` the name `to`, replacing a closed entry without copying its bytes. */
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

const SUFFIX = { data: "", ranges: ".ranges", head: ".head" } as const;

export function entryName(entry: StoreEntry): string {
  switch (entry.kind) {
    case "data":
    case "ranges":
    case "head":
      return entry.md5 + SUFFIX[entry.kind];
    case "owner":
      return `${entry.attachmentKey}.owner`;
    case "inventory":
      return "owners";
    case "pendingInventory":
      return "owners.tmp";
    case "pendingOwner":
      return "owner.tmp";
    case "part":
      return `${entry.id}.part`;
  }
}

const isMd5 = Schema.is(Md5);
const isZoteroKey = Schema.is(ZoteroKey);
const isPartId = Schema.is(PartId);

export function parseEntryName(name: string): StoreEntry | null {
  if (name === "owners") return { kind: "inventory" };
  if (name === "owners.tmp") return { kind: "pendingInventory" };
  if (name === "owner.tmp") return { kind: "pendingOwner" };
  const dot = name.indexOf(".");
  const stem = dot === -1 ? name : name.slice(0, dot);
  const suffix = dot === -1 ? "" : name.slice(dot);
  if (isMd5(stem)) {
    if (suffix === SUFFIX.data) return { kind: "data", md5: stem };
    if (suffix === SUFFIX.ranges) return { kind: "ranges", md5: stem };
    if (suffix === SUFFIX.head) return { kind: "head", md5: stem };
    return null;
  }
  if (isPartId(stem))
    return suffix === ".part" ? { kind: "part", id: stem } : null;
  return isZoteroKey(stem) && suffix === ".owner"
    ? { kind: "owner", attachmentKey: stem }
    : null;
}

const float64s = (values: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setFloat64(index * 8, value, true));
  return bytes;
};

const isOffset = (value: number) => Number.isSafeInteger(value) && value >= 0;

export function encodeRange(range: ByteRange): Uint8Array {
  return float64s([range.start, range.end]);
}

export function decodeRanges(bytes: Uint8Array): readonly ByteRange[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ranges: ByteRange[] = [];
  const whole = bytes.byteLength - (bytes.byteLength % RANGE_RECORD_BYTES);
  for (let at = 0; at < whole; at += RANGE_RECORD_BYTES) {
    const start = view.getFloat64(at, true);
    const end = view.getFloat64(at + 8, true);
    if (isOffset(start) && isOffset(end) && end > start)
      ranges.push({ start, end });
  }
  return ranges;
}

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
const decodeRecord = Schema.decodeOption(Schema.fromJsonString(Owner));
const decodeOwners = Schema.decodeOption(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([ZoteroKey, Owner]))),
);

// A version byte and the UTF-8 byte length frame each JSON value.
const VERSION = 1;
const HEADER = 5;

function encode(value: unknown): Uint8Array {
  const body = encoder.encode(JSON.stringify(value));
  const bytes = new Uint8Array(HEADER + body.length);
  bytes[0] = VERSION;
  new DataView(bytes.buffer).setUint32(1, body.length);
  bytes.set(body, HEADER);
  return bytes;
}

function decode(bytes: Uint8Array): string | null {
  if (bytes.length < HEADER || bytes[0] !== VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint32(1) !== bytes.length - HEADER) return null;
  try {
    return utf8.decode(bytes.subarray(HEADER));
  } catch {
    return null;
  }
}

export function encodeInventory(owners: ReadonlyMap<ZoteroKey, OwnerRecord>) {
  const records = encode([...owners]);
  const bytes = new Uint8Array(sha256.outputLen + records.length);
  bytes.set(sha256(records));
  bytes.set(records, sha256.outputLen);
  return bytes;
}

export function decodeInventory(bytes: Uint8Array) {
  const records = bytes.subarray(sha256.outputLen);
  if (!sha256(records).every((byte, i) => byte === bytes[i])) return null;
  const text = decode(records);
  if (text === null) return null;
  const rows = Option.getOrNull(decodeOwners(text));
  if (rows === null) return null;
  const owners = new Map(rows);
  return owners.size === rows.length ? owners : null;
}

export function encodeOwner(owner: OwnerRecord): Uint8Array {
  return encode(owner);
}

export function decodeOwner(bytes: Uint8Array): OwnerRecord | null {
  if (bytes[0] === VERSION) {
    const text = decode(bytes);
    return text === null ? null : Option.getOrNull(decodeRecord(text));
  }

  return decodeLegacyOwner(bytes);
}

export function decodeLegacyOwner(bytes: Uint8Array): OwnerRecord | null {
  if (bytes.byteLength <= OWNER_KEYS_BYTES + 1 || bytes.at(-1) !== NEWLINE)
    return null;
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return null;
  }
  const md5 = text.slice(0, 32);
  const itemKey = text.slice(32, OWNER_KEYS_BYTES);
  const rest = text.slice(OWNER_KEYS_BYTES, -1);
  const cut = rest.lastIndexOf("\n");
  const tail = rest.slice(cut + 1);
  const line = cut !== -1 && isMd5(tail) ? tail : null;
  const name = line === null ? rest : rest.slice(0, cut);
  return isMd5(md5) && isZoteroKey(itemKey)
    ? {
        md5,
        itemKey,
        name,
        newerInPart: line === md5 ? null : line,
        legacy: true,
      }
    : null;
}
