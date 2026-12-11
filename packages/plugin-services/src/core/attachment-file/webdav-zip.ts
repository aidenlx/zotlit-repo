import type { ByteRange } from "#worker/attachment-file/store.ts";

/**
 * How the one entry of an attachment's ZIP is stored. Zotero writes
 * `<KEY>.zip` to a WebDAV server for each attachment; a PDF attachment's ZIP
 * holds the PDF alone.
 */
export type ZipMethod = "store" | "deflate";

/** The one entry of a ZIP, as its central directory states it. */
export interface ZipEntry {
  readonly method: ZipMethod;
  readonly compressedSize: number;
  /** The size of the file: the read writes no byte past it. */
  readonly size: number;
  readonly localHeaderOffset: number;
}

/**
 * The read of an attachment's ZIP, decided from its last bytes before any
 * byte of its entry: the entry, and `span`, the bytes from the entry's local
 * header to the central directory, which hold the header, the data and any
 * data descriptor.
 */
export interface ZipPlan {
  readonly kind: "plan";
  readonly zipSize: number;
  readonly entry: ZipEntry;
  readonly span: ByteRange;
}

/** Why the plugin reads no file from a ZIP. */
export type ZipRefusal =
  /** No end record of a ZIP on one disk in its last bytes, or no central directory where it points. */
  | { readonly kind: "no-directory" }
  | { readonly kind: "zip64" }
  /** A web snapshot, or a file with other files beside it. */
  | { readonly kind: "several-entries"; readonly entries: number }
  | { readonly kind: "encrypted" }
  | { readonly kind: "method"; readonly method: number }
  /** An offset or a size that points outside the ZIP or across its central directory. */
  | { readonly kind: "outside" }
  /** A STORE entry whose two sizes differ, or a local header that states another method or other sizes than the directory. */
  | { readonly kind: "disagrees" }
  /** A file larger than the store takes. */
  | { readonly kind: "too-large"; readonly size: number };

const END_RECORD = 0x06_05_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const ZIP64_LOCATOR = 0x07_06_4b_50;
const END_LENGTH = 22;
const CENTRAL_LENGTH = 46;
const LOCAL_LENGTH = 30;
const COMMENT_MAX = 0xff_ff;
const MAX16 = 0xff_ff;
const MAX32 = 0xff_ff_ff_ff;
/** Encrypted, strong encryption, masked local header. */
const ENCRYPTED = 0x1 | 0x40 | 0x20_00;
/** The sizes follow the data in a descriptor; the local header holds zeros. */
const DESCRIPTOR = 0x8;
const METHODS: Readonly<Record<number, ZipMethod>> = {
  0: "store",
  8: "deflate",
};

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * The plan of the read of a ZIP of `zipSize` bytes from `tail`, its last
 * bytes, or why there is none. It takes a ZIP of one entry, STORE or DEFLATE,
 * on one disk, with no zip64 field and no encryption, whose central directory
 * is inside `tail` and whose entry is at most `limit` bytes.
 */
export function zipPlanOf(
  tail: Uint8Array,
  zipSize: number,
  limit: number,
): ZipPlan | ZipRefusal {
  const at = viewOf(tail);
  const tailStart = zipSize - tail.byteLength;
  let end = -1;
  const lowest = Math.max(0, tail.byteLength - END_LENGTH - COMMENT_MAX);
  for (let i = tail.byteLength - END_LENGTH; i >= lowest; i -= 1)
    if (
      at.getUint32(i, true) === END_RECORD &&
      i + END_LENGTH + at.getUint16(i + 20, true) === tail.byteLength
    ) {
      end = i;
      break;
    }
  if (end < 0) return { kind: "no-directory" };
  if (end >= 20 && at.getUint32(end - 20, true) === ZIP64_LOCATOR)
    return { kind: "zip64" };
  const entries = at.getUint16(end + 10, true);
  const directorySize = at.getUint32(end + 12, true);
  const directoryOffset = at.getUint32(end + 16, true);
  if (entries === MAX16 || directorySize === MAX32 || directoryOffset === MAX32)
    return { kind: "zip64" };
  if (
    at.getUint16(end + 4, true) !== 0 ||
    at.getUint16(end + 6, true) !== 0 ||
    at.getUint16(end + 8, true) !== entries ||
    entries === 0
  )
    return { kind: "no-directory" };
  if (entries > 1) return { kind: "several-entries", entries };
  if (directoryOffset + directorySize > tailStart + end)
    return { kind: "outside" };
  const c = directoryOffset - tailStart;
  if (
    c < 0 ||
    directorySize < CENTRAL_LENGTH ||
    at.getUint32(c, true) !== CENTRAL
  )
    return { kind: "no-directory" };
  const flags = at.getUint16(c + 8, true);
  const method = at.getUint16(c + 10, true);
  const compressedSize = at.getUint32(c + 20, true);
  const size = at.getUint32(c + 24, true);
  const named =
    at.getUint16(c + 28, true) +
    at.getUint16(c + 30, true) +
    at.getUint16(c + 32, true);
  const localHeaderOffset = at.getUint32(c + 42, true);
  if (CENTRAL_LENGTH + named > directorySize) return { kind: "outside" };
  if (compressedSize === MAX32 || size === MAX32 || localHeaderOffset === MAX32)
    return { kind: "zip64" };
  if ((flags & ENCRYPTED) !== 0) return { kind: "encrypted" };
  const read = METHODS[method];
  if (read === undefined) return { kind: "method", method };
  if (read === "store" && compressedSize !== size) return { kind: "disagrees" };
  if (size > limit) return { kind: "too-large", size };
  if (localHeaderOffset + LOCAL_LENGTH + compressedSize > directoryOffset)
    return { kind: "outside" };
  return {
    kind: "plan",
    zipSize,
    entry: { method: read, compressedSize, size, localHeaderOffset },
    span: { start: localHeaderOffset, end: directoryOffset },
  };
}

/**
 * The length of the local header at the start of `head`, `null` while
 * `head` is too short to tell, or why it is not the header of the planned
 * entry. A header with a data descriptor holds no sizes; the directory's
 * stand.
 */
function localHeaderLength(
  head: Uint8Array,
  plan: ZipPlan,
): number | ZipRefusal | null {
  if (head.byteLength < LOCAL_LENGTH) return null;
  const at = viewOf(head);
  const { entry, span } = plan;
  if (at.getUint32(0, true) !== LOCAL) return { kind: "outside" };
  const flags = at.getUint16(6, true);
  if ((flags & ENCRYPTED) !== 0) return { kind: "encrypted" };
  if (METHODS[at.getUint16(8, true)] !== entry.method)
    return { kind: "disagrees" };
  if (
    (flags & DESCRIPTOR) === 0 &&
    (at.getUint32(18, true) !== entry.compressedSize ||
      at.getUint32(22, true) !== entry.size)
  )
    return { kind: "disagrees" };
  const length = LOCAL_LENGTH + at.getUint16(26, true) + at.getUint16(28, true);
  if (span.start + length + entry.compressedSize > span.end)
    return { kind: "outside" };
  return length;
}

const EMPTY = new Uint8Array(0);

/**
 * Reads the planned entry out of the bytes of its span, handed in file order
 * from `span.start`: each call answers the entry's data among the bytes it
 * got, a view of them, or why the local header is not the entry's.
 */
export function entryReader(
  plan: ZipPlan,
): (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> | ZipRefusal {
  let received = 0;
  let head: Uint8Array<ArrayBuffer> | null = EMPTY;
  let dataStart = -1;
  return (bytes) => {
    const from = received;
    received += bytes.byteLength;
    if (head !== null) {
      const joined = new Uint8Array(head.byteLength + bytes.byteLength);
      joined.set(head);
      joined.set(bytes, head.byteLength);
      const length = localHeaderLength(joined, plan);
      if (typeof length === "object" && length !== null) return length;
      if (length === null || joined.byteLength < length) {
        head = joined;
        return EMPTY;
      }
      head = null;
      dataStart = length;
    }
    const dataEnd = dataStart + plan.entry.compressedSize;
    const start = Math.max(from, dataStart) - from;
    const end = Math.min(received, dataEnd) - from;
    return end > start ? bytes.subarray(start, end) : EMPTY;
  };
}
