import { Effect, Schema } from "effect";

import { Md5 } from "@zotlit/zotero-api";

export { Md5 };

export interface FileIdentity {
  readonly md5: Md5;
  readonly size: number;
}

export class SourceReadFailed extends Schema.TaggedError<
  SourceReadFailed,
  { readonly brand: unique symbol }
>()("SourceReadFailed", {
  reason: Schema.Literals([
    "offline",
    "refused",
    "gone",
    "changed",
    "unreadable",
    "failed",
  ]),
  message: Schema.String,
}) {}

export interface RangedSource extends FileIdentity {
  readonly kind: "ranged";
  /** `offset` and `length` name a range inside the file: `length > 0` and `offset + length <= size`. */
  read(
    offset: number,
    length: number,
  ): Effect.Effect<Uint8Array, SourceReadFailed>;
}

/**
 * Hands the bytes of a whole file to `write` in file order, from offset 0,
 * each piece a copy of at most `WHOLE_PIECE_BYTES`. The source checks the
 * md5 of the file before it hands on the last piece, so a writer that got
 * every piece got the file that the library names.
 */
export type WholeDownload = <E>(
  write: (bytes: Uint8Array) => Effect.Effect<void, E>,
) => Effect.Effect<void, SourceReadFailed | E>;

/** The most bytes of one piece of a whole download: one message to the store's Worker. */
export const WHOLE_PIECE_BYTES = 2 * 1024 * 1024;

export interface WholeSource extends FileIdentity {
  readonly kind: "whole";
  readonly download: WholeDownload;
}

/**
 * The whole download of a file whose bytes arrive at once, checked by
 * `bytes`: it hands them on in pieces, each a copy.
 */
export const downloadOfBytes =
  (bytes: Effect.Effect<Uint8Array, SourceReadFailed>): WholeDownload =>
  (write) =>
    Effect.flatMap(bytes, (file) =>
      Effect.gen(function* () {
        for (let start = 0; start < file.byteLength; start += WHOLE_PIECE_BYTES)
          yield* write(file.slice(start, start + WHOLE_PIECE_BYTES));
      }),
    );

/** The bytes of a whole source in memory: for a file that its size allows to hold whole. */
export const collectWhole = (
  source: WholeSource,
): Effect.Effect<Uint8Array, SourceReadFailed> =>
  Effect.suspend(() => {
    const file = new Uint8Array(source.size);
    let at = 0;
    return source
      .download((bytes) =>
        Effect.sync(() => {
          file.set(bytes, at);
          at += bytes.byteLength;
        }),
      )
      .pipe(Effect.as(file));
  });

export type AttachmentSource = RangedSource | WholeSource;

export type FileUnavailableReason =
  | { readonly kind: "not-in-source" }
  | { readonly kind: "several-files" }
  | {
      readonly kind: "over-size-limit";
      /** `null` when the source did not tell the size. */
      readonly size: number | null;
      readonly limit: number;
    }
  | { readonly kind: "plan-required" }
  /** The credential reads the library but not its files. */
  | { readonly kind: "no-file-access" }
  /** The source asked for a pause that still holds. */
  | { readonly kind: "rate-limited" }
  | { readonly kind: "offline" }
  | { readonly kind: "group-library" }
  /** The user's WebDAV server refused the user name and password. */
  | { readonly kind: "webdav-refused" }
  /** The user's WebDAV server asks for Digest authentication alone. */
  | { readonly kind: "webdav-digest" }
  /** The server sends no part of a file, and the file is over `limit`. */
  | { readonly kind: "no-range"; readonly size: number; readonly limit: number }
  /** The file is stored in a form the plugin does not read. */
  | { readonly kind: "unreadable-zip" }
  /** The source holds a newer file than the one the library names. */
  | { readonly kind: "file-changed" };

export type AttachmentFileAnswer<
  Reason extends FileUnavailableReason = FileUnavailableReason,
> =
  | {
      readonly kind: "file";
      readonly source: AttachmentSource;
      readonly name: string;
    }
  | { readonly kind: "unavailable"; readonly reason: Reason };
