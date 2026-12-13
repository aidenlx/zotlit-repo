import type { Effect, Option } from "effect";
import { Schema } from "effect";

import { Md5 } from "./source.ts";
import type { ByteRange, StoreFailed } from "./store.ts";

/**
 * The attachment file store of a vault is one folder of the origin private
 * file system, `zotlit/<vault ID path>/files/`, beside the replica's pool.
 * It holds five kinds of entry, each named by the key it describes, and
 * the two entries of its count:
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
 *   newline. While the store holds a newer version of the file in part, its
 *   md5 and a newline follow; a record written before has none.
 * - `<part>.part`: the bytes of one whole download while it runs, at their
 *   offsets, under a name that the store makes for it. No read of a file
 *   sees them: the commit of the download moves the entry to `<md5>` once
 *   its md5 is checked, and every other end of the download removes it, as
 *   the next start of the store removes one that a crash left.
 * - `index`: what the store counted when it last counted its files: the
 *   bytes written and the time of the last open of each md5, and each owner
 *   record. A header gives the length and a checksum of the rest, so a torn
 *   index reads as absent.
 * - `journal`: the md5s and attachment keys whose entries the store changed
 *   since it wrote the index, one per line, each line added before the
 *   change. The store holds its access handle while it runs.
 *
 * A store that starts takes the index in place of each head, presence log
 * and owner record, and reads again only the entries that the journal names.
 * A name that the folder lists and the index lacks, or the reverse, must be
 * in the journal, or the store counts every file again: so does a store with
 * no index, a torn one, or a journal that another store holds.
 *
 * A half-written state reads as less, never as wrong bytes. A write lands its
 * bytes before its range record, so a lost or torn record leaves the range
 * missing. A torn tail of the log is ignored, and a range counts only up to
 * the length of `<md5>`, so a store that the system cleared reads as empty.
 * A torn head reads as absent: the file is the oldest to evict. A torn owner
 * reads as absent: the attachment is not found and is opened again from its
 * source, and until then its file belongs to no attachment, which only a
 * clear removes.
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
  | { readonly kind: "part"; readonly id: PartId }
  | { readonly kind: "index" }
  | { readonly kind: "journal" };

export interface FileHead {
  readonly size: number;
  readonly openedAt: number;
}

export interface FileRecord {
  readonly bytes: number;
  readonly openedAt: number;
}

export interface OwnerRecord {
  readonly md5: Md5;
  readonly itemKey: ZoteroKey;
  readonly name: string;
  readonly newerInPart: Md5 | null;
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

export interface StoreFolder {
  readonly names: Effect.Effect<readonly string[], StoreFailed>;
  open(
    name: string,
    mode: "existing" | "create",
  ): Effect.Effect<Option.Option<StoreFile>, StoreFailed>;
  /** Removing a name that is absent succeeds. */
  remove(name: string): Effect.Effect<void, StoreFailed>;
  /** Gives the closed entry `from` the name `to`, which no entry holds, with no copy of its bytes. */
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
    case "part":
      return `${entry.id}.part`;
    case "index":
    case "journal":
      return entry.kind;
  }
}

const isMd5 = Schema.is(Md5);
const isZoteroKey = Schema.is(ZoteroKey);
const isPartId = Schema.is(PartId);

export function parseEntryName(name: string): StoreEntry | null {
  if (name === "index" || name === "journal") return { kind: name };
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

export function encodeOwner(owner: OwnerRecord): Uint8Array {
  const newer = owner.newerInPart === null ? "" : `${owner.newerInPart}\n`;
  return new TextEncoder().encode(
    `${owner.md5}${owner.itemKey}${owner.name}\n${newer}`,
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
  const rest = text.slice(OWNER_KEYS_BYTES, -1);
  const cut = rest.lastIndexOf("\n");
  const tail = rest.slice(cut + 1);
  const line = cut !== -1 && isMd5(tail) ? tail : null;
  const name = line === null ? rest : rest.slice(0, cut);
  return isMd5(md5) && isZoteroKey(itemKey)
    ? { md5, itemKey, name, newerInPart: line === md5 ? null : line }
    : null;
}

export interface StoreIndex {
  readonly owners: ReadonlyMap<ZoteroKey, OwnerRecord>;
  readonly files: ReadonlyMap<Md5, FileRecord>;
}

const INDEX_HEADER = "zotlit-store-index 1";
const encoder = new TextEncoder();

function checksum(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16);
}

export function encodeIndex(index: StoreIndex): Uint8Array {
  const body = encoder.encode(
    JSON.stringify({
      owners: Array.from(index.owners, ([key, owner]) => [
        key,
        owner.md5,
        owner.itemKey,
        owner.name,
        owner.newerInPart,
      ]),
      files: Array.from(index.files, ([md5, file]) => [
        md5,
        file.bytes,
        Number.isFinite(file.openedAt) ? file.openedAt : null,
      ]),
    }),
  );
  const header = encoder.encode(
    `${INDEX_HEADER} ${body.byteLength} ${checksum(body)}\n`,
  );
  const bytes = new Uint8Array(header.byteLength + body.byteLength);
  bytes.set(header);
  bytes.set(body, header.byteLength);
  return bytes;
}

const ownerOf = (row: unknown): [ZoteroKey, OwnerRecord] | null => {
  if (!Array.isArray(row) || row.length !== 5) return null;
  const values: readonly unknown[] = row;
  const [key, md5, itemKey, name, newerInPart] = values;
  return isZoteroKey(key) &&
    isMd5(md5) &&
    isZoteroKey(itemKey) &&
    typeof name === "string" &&
    (newerInPart === null || isMd5(newerInPart))
    ? [key, { md5, itemKey, name, newerInPart }]
    : null;
};

const fileOf = (row: unknown): [Md5, FileRecord] | null => {
  if (!Array.isArray(row) || row.length !== 3) return null;
  const values: readonly unknown[] = row;
  const [md5, bytes, openedAt] = values;
  return isMd5(md5) &&
    typeof bytes === "number" &&
    isOffset(bytes) &&
    (openedAt === null ||
      (typeof openedAt === "number" && Number.isFinite(openedAt)))
    ? [md5, { bytes, openedAt: openedAt ?? Number.NEGATIVE_INFINITY }]
    : null;
};

const rowsOf = <A>(rows: unknown, row: (value: unknown) => A | null) => {
  if (!Array.isArray(rows)) return null;
  const decoded: A[] = [];
  for (const value of rows) {
    const one = row(value);
    if (one === null) return null;
    decoded.push(one);
  }
  return decoded;
};

export function decodeIndex(bytes: Uint8Array): StoreIndex | null {
  const end = bytes.indexOf(NEWLINE);
  if (end === -1) return null;
  const [name, version, length, sum, ...rest] = new TextDecoder()
    .decode(bytes.subarray(0, end))
    .split(" ");
  if (`${name} ${version}` !== INDEX_HEADER || rest.length > 0) return null;
  const body = bytes.subarray(end + 1, end + 1 + Number(length));
  if (body.byteLength !== Number(length) || checksum(body) !== sum) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(body));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { owners, files } = parsed as Record<string, unknown>;
  const ownerRows = rowsOf(owners, ownerOf);
  const fileRows = rowsOf(files, fileOf);
  return ownerRows === null || fileRows === null
    ? null
    : { owners: new Map(ownerRows), files: new Map(fileRows) };
}

export type JournalLine =
  | { readonly md5: Md5 }
  | { readonly attachmentKey: ZoteroKey };

export function encodeJournalLine(line: JournalLine): Uint8Array {
  return encoder.encode(`${"md5" in line ? line.md5 : line.attachmentKey}\n`);
}

/**
 * The md5s and keys that a journal names. A line that a crash cut before its
 * newline belongs to a change that had not begun; any other line that names
 * neither makes the journal damaged.
 */
export function decodeJournal(
  bytes: Uint8Array,
): { readonly md5s: Set<Md5>; readonly owners: Set<ZoteroKey> } | null {
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return null;
  }
  const lines = text.split("\n").slice(0, -1);
  const md5s = new Set<Md5>();
  const owners = new Set<ZoteroKey>();
  for (const line of lines) {
    if (isMd5(line)) md5s.add(line);
    else if (isZoteroKey(line)) owners.add(line);
    else return null;
  }
  return { md5s, owners };
}
