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
