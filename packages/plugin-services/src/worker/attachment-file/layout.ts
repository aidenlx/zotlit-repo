import type { Effect, Option } from "effect";
import { Schema } from "effect";

import { Md5 } from "./source.ts";
import type { ByteRange, StoreFailed } from "./store.ts";

/**
 * The attachment file store of a vault is one folder of the origin private
 * file system, `zotlit/<vault ID path>/files/`, beside the replica's pool.
 * It holds five kinds of entry, each named by the key it describes:
 *
 * - `<md5>`: the file's bytes at their own offsets. A range that was never
 *   written is a hole, so the file is only as long as its last written byte.
 * - `<md5>.ranges`: the presence log, one 16-byte record (start, end as
 *   little-endian float64) appended after each write of a range.
 * - `<md5>.head`: 16 bytes, the size of the file and the time it was last
 *   opened (ms since the epoch), rewritten at each open and at no page read.
 *   Eviction removes the files opened longest ago first.
 * - `<attachmentKey>.owner`: 40 ASCII bytes, the md5 of the attachment's file
 *   and the key of its top-level item, then the file name in UTF-8 and a
 *   newline that ends the record.
 * - `<itemKey>.kept`: empty; it exists while the item is kept on this device.
 *
 * A half-written state reads as less, never as wrong bytes. A write lands its
 * bytes before its range record, so a lost or torn record leaves the range
 * missing. A torn tail of the log is ignored, and a range counts only up to
 * the length of `<md5>`, so a store that the system cleared reads as empty.
 * A torn head or owner reads as absent: the file is the oldest to evict, or
 * the attachment is not found and is opened again from its source.
 */
export const FILES_FOLDER = "files";

export const ZoteroKey = Schema.String.check(
  Schema.isPattern(/^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u),
).pipe(Schema.brand("ZoteroKey"));
export type ZoteroKey = typeof ZoteroKey.Type;

export type StoreEntry =
  | { readonly kind: "data"; readonly md5: Md5 }
  | { readonly kind: "ranges"; readonly md5: Md5 }
  | { readonly kind: "head"; readonly md5: Md5 }
  | { readonly kind: "owner"; readonly attachmentKey: ZoteroKey }
  | { readonly kind: "kept"; readonly itemKey: ZoteroKey };

export interface FileHead {
  readonly size: number;
  readonly openedAt: number;
}

export interface OwnerRecord {
  readonly md5: Md5;
  readonly itemKey: ZoteroKey;
  readonly name: string;
}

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

/** The store's folder: OPFS in the Worker, memory in tests. */
export interface StoreFolder {
  readonly names: Effect.Effect<readonly string[], StoreFailed>;
  open(
    name: string,
    mode: "existing" | "create",
  ): Effect.Effect<Option.Option<StoreFile>, StoreFailed>;
  /** Removing a name that is absent succeeds. */
  remove(name: string): Effect.Effect<void, StoreFailed>;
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
    case "kept":
      return `${entry.itemKey}.kept`;
  }
}

const isMd5 = Schema.is(Md5);
const isZoteroKey = Schema.is(ZoteroKey);

export function parseEntryName(name: string): StoreEntry | null {
  const dot = name.indexOf(".");
  const stem = dot === -1 ? name : name.slice(0, dot);
  const suffix = dot === -1 ? "" : name.slice(dot);
  if (isMd5(stem)) {
    if (suffix === SUFFIX.data) return { kind: "data", md5: stem };
    if (suffix === SUFFIX.ranges) return { kind: "ranges", md5: stem };
    if (suffix === SUFFIX.head) return { kind: "head", md5: stem };
    return null;
  }
  if (!isZoteroKey(stem)) return null;
  if (suffix === ".owner") return { kind: "owner", attachmentKey: stem };
  if (suffix === ".kept") return { kind: "kept", itemKey: stem };
  return null;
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

export function encodeOwner(owner: OwnerRecord): Uint8Array {
  return new TextEncoder().encode(
    `${owner.md5}${owner.itemKey}${owner.name}\n`,
  );
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export function decodeOwner(bytes: Uint8Array): OwnerRecord | null {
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
  const name = text.slice(OWNER_KEYS_BYTES, -1);
  return isMd5(md5) && isZoteroKey(itemKey) ? { md5, itemKey, name } : null;
}
